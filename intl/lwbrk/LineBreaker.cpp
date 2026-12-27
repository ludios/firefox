/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "mozilla/intl/LineBreaker.h"

#include "icu4x/diplomat_runtime.hpp"
#include "icu4x/LineBreakIteratorLatin1.hpp"
#include "icu4x/LineBreakIteratorUtf16.hpp"
#include "icu4x/LineSegmenter.hpp"
#include "icu4x/Locale.hpp"
#include "LineBreakCache.h"
#include "nsExpirationTracker.h"
#include "nsString.h"
#include "nsTArray.h"
#include "nsThreadUtils.h"
#include "mozilla/Array.h"
#include "mozilla/CheckedInt.h"
#include "mozilla/EnumeratedArray.h"
#include "mozilla/StaticPtr.h"
#include "mozilla/intl/Segmenter.h"
#include "mozilla/intl/UnicodeProperties.h"

#include <memory>
#include <utility>

using namespace icu4x;
using namespace mozilla;
using namespace mozilla::intl;

static LineBreakStrictness ConvertLineBreakRuleToICU4X(LineBreakRule aLevel) {
  switch (aLevel) {
    case LineBreakRule::Auto:
    case LineBreakRule::Strict:
      return LineBreakStrictness::Strict;
    case LineBreakRule::Loose:
      return LineBreakStrictness::Loose;
    case LineBreakRule::Normal:
      return LineBreakStrictness::Normal;
    case LineBreakRule::Anywhere:
      return LineBreakStrictness::Anywhere;
  }
  MOZ_ASSERT_UNREACHABLE("should have been handled already");
  return LineBreakStrictness::Normal;
}

static LineBreakWordOption ConvertWordBreakRuleToICU4X(
    WordBreakRule aWordBreak) {
  switch (aWordBreak) {
    case WordBreakRule::Normal:
      return LineBreakWordOption::Normal;
    case WordBreakRule::BreakAll:
      return LineBreakWordOption::BreakAll;
    case WordBreakRule::KeepAll:
      return LineBreakWordOption::KeepAll;
  }
  MOZ_ASSERT_UNREACHABLE("should have been handled already");
  return LineBreakWordOption::Normal;
}

namespace {

struct CachedLineSegmenter {
  nsExpirationState* GetExpirationState() { return &mExpirationState; }

  nsExpirationState mExpirationState;
  std::unique_ptr<LineSegmenter> mSegmenter;
};

class LineSegmenterCache final
    : public nsExpirationTracker<CachedLineSegmenter, 2> {
 public:
  // Expire each non-default segmenter after 1-2 minutes of inactivity.
  LineSegmenterCache() : nsExpirationTracker(60'000, "LineSegmenterCache"_ns) {}

  const LineSegmenter* Get(LineBreakWordOption aWordOption,
                           LineBreakStrictness aStrictness,
                           bool aIsChineseOrJapanese,
                           std::unique_ptr<LineSegmenter>& aUncached) {
    auto& entry = mEntries[aWordOption][aStrictness][aIsChineseOrJapanese];
    nsresult rv;
    if (entry.mSegmenter) {
      rv = MarkUsed(&entry);
    } else {
      entry.mSegmenter =
          CreateLineSegmenter(aWordOption, aStrictness, aIsChineseOrJapanese);
      rv = AddObject(&entry);
    }

    if (NS_FAILED(rv)) {
      // Keep an untracked segmenter alive only for this iterator.
      aUncached = std::move(entry.mSegmenter);
      return aUncached.get();
    }
    return entry.mSegmenter.get();
  }

 private:
  static std::unique_ptr<LineSegmenter> CreateLineSegmenter(
      LineBreakWordOption aWordOption, LineBreakStrictness aStrictness,
      bool aIsChineseOrJapanese) {
    std::unique_ptr<icu4x::Locale> locale;
    if (aIsChineseOrJapanese) {
      locale = icu4x::Locale::from_string("zh").ok().value_or(nullptr);
    }
    return LineSegmenter::create_lstm_with_options_v2(
        locale.get(), {.strictness = aStrictness, .word_option = aWordOption});
  }

  void NotifyExpired(CachedLineSegmenter* aEntry) override {
    RemoveObject(aEntry);
    aEntry->mSegmenter.reset();
  }

  using ByLanguage = Array<CachedLineSegmenter, 2>;
  using ByStrictness = EnumeratedArray<LineBreakStrictness::Value, ByLanguage,
                                       LineBreakStrictness::Anywhere + 1>;
  EnumeratedArray<LineBreakWordOption::Value, ByStrictness,
                  LineBreakWordOption::KeepAll + 1>
      mEntries;
};

StaticAutoPtr<LineSegmenter> sDefaultLineSegmenter;
StaticAutoPtr<LineSegmenterCache> sLineSegmenterCache;

const LineSegmenter* GetLineSegmenter(
    WordBreakRule aWordBreak, LineBreakRule aLevel, bool aIsChineseOrJapanese,
    std::unique_ptr<LineSegmenter>& aUncached) {
  MOZ_RELEASE_ASSERT(NS_IsMainThread());
  const LineBreakWordOption wordOption =
      ConvertWordBreakRuleToICU4X(aWordBreak);
  const LineBreakStrictness strictness = ConvertLineBreakRuleToICU4X(aLevel);
  if (wordOption == LineBreakWordOption::Normal &&
      strictness == LineBreakStrictness::Strict && !aIsChineseOrJapanese) {
    if (!sDefaultLineSegmenter) {
      sDefaultLineSegmenter = LineSegmenter::create_auto().release();
    }
    return sDefaultLineSegmenter;
  }

  if (!sLineSegmenterCache) {
    sLineSegmenterCache = new LineSegmenterCache();
  }
  return sLineSegmenterCache->Get(wordOption, strictness, aIsChineseOrJapanese,
                                  aUncached);
}

}  // namespace

void LineBreaker::ComputeBreakPositions(Span<const char16_t> aText,
                                        WordBreakRule aWordBreak,
                                        LineBreakRule aLevel,
                                        bool aIsChineseOrJapanese,
                                        Span<uint8_t> aBreakBefore) {
  MOZ_ASSERT(aText.Length() == aBreakBefore.Length());

  const size_t length = aText.Length();
  if (length == 1) {
    // Although UAX#14 LB2 rule requires never breaking at the start of text
    // (SOT), ICU4X line segmenter API is designed to match other segmenter in
    // UAX#29 to always break at the start of text. Hence the optimization
    // here to avoid calling into ICU4X line segmenter.
    aBreakBefore[0] = 1;
    return;
  }

  // We only cache line-breaks if we think the text is likely to hit the slow
  // (LSTM) codepath in icu_segmenter. To avoid scanning the entire text just
  // to make that decision, we probe every /kStride/ characters.
  bool useCache = [=]() {
    const uint32_t kStride = 8;
    for (uint32_t i = 0; i < length; i += kStride) {
      if (intl::UnicodeProperties::IsScriptioContinua(aText[i])) {
        return true;
      }
    }
    return false;
  }();
  Maybe<LineBreakCache::Entry> entry;
  if (useCache) {
    LineBreakCache::KeyType key{aText.Elements(), length, aWordBreak, aLevel,
                                aIsChineseOrJapanese};
    entry.emplace(LineBreakCache::Cache()->Lookup(key));
    if (*entry) {
      auto& breakBefore = entry->Data().mBreaks;
      LineBreakCache::CopyAndFill(breakBefore, aBreakBefore);
      return;
    }
  }

  std::fill(aBreakBefore.begin(), aBreakBefore.end(), 0);

  CheckedInt<int32_t> checkedLength = length;
  if (checkedLength.isValid()) {
    std::unique_ptr<LineSegmenter> uncached;
    auto* segmenter =
        GetLineSegmenter(aWordBreak, aLevel, aIsChineseOrJapanese, uncached);
    auto iterator =
        segmenter->segment16(std::u16string_view{aText.Elements(), length});

    while (true) {
      const int32_t nextPos = iterator->next();
      if (nextPos < 0 || nextPos >= checkedLength.value()) {
        break;
      }
      aBreakBefore[nextPos] = 1;
    }
  }

  if (useCache) {
    // As a very simple memory saving measure we trim off trailing elements
    // that are false before caching.
    auto* afterLastTrue = aBreakBefore.Elements() + length;
    while (!*(afterLastTrue - 1)) {
      if (--afterLastTrue == aBreakBefore.Elements()) {
        break;
      }
    }

    entry->Set(LineBreakCache::EntryType{
        nsString(aText.Elements(), aText.Length()),
        nsTArray<uint8_t>(aBreakBefore.Elements(),
                          afterLastTrue - aBreakBefore.Elements()),
        aWordBreak, aLevel, aIsChineseOrJapanese});
  }
}

void LineBreaker::ComputeBreakPositions(Span<const uint8_t> aText,
                                        WordBreakRule aWordBreak,
                                        LineBreakRule aLevel,
                                        bool aIsChineseOrJapanese,
                                        Span<uint8_t> aBreakBefore) {
  MOZ_ASSERT(aText.Length() == aBreakBefore.Length());

  const size_t length = aText.Length();
  if (length == 1) {
    // Although UAX#14 LB2 rule requires never breaking at the start of text
    // (SOT), ICU4X line segmenter API is designed to match other segmenter in
    // UAX#29 to always break at the start of text. Hence the optimization
    // here to avoid calling into ICU4X line segmenter.
    aBreakBefore[0] = 1;
    return;
  }

  std::fill(aBreakBefore.begin(), aBreakBefore.end(), 0);

  CheckedInt<int32_t> checkedLength = length;
  if (!checkedLength.isValid()) {
    return;
  }

  std::unique_ptr<LineSegmenter> uncached;
  auto* segmenter =
      GetLineSegmenter(aWordBreak, aLevel, aIsChineseOrJapanese, uncached);
  auto iterator = segmenter->segment_latin1(
      diplomat::span<const uint8_t>{aText.Elements(), length});

  while (true) {
    const int32_t nextPos = iterator->next();
    if (nextPos < 0 || nextPos >= checkedLength.value()) {
      break;
    }
    aBreakBefore[nextPos] = 1;
  }
}

void LineBreaker::Shutdown() {
  MOZ_ASSERT(NS_IsMainThread());
  sLineSegmenterCache = nullptr;
  sDefaultLineSegmenter = nullptr;
}
