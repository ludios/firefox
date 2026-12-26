/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <string>

#include "2D.h"
#include "TestBase.h"
#include "TestBugs.h"
#include "TestScaling.h"
#include "gtest/gtest.h"

TEST(Moz2D, Bugs)
{
  TestBugs* test = new TestBugs();
  int failures = 0;
  test->RunTests(&failures);
  delete test;

  ASSERT_EQ(failures, 0);
}

TEST(Moz2D, Scaling)
{
  TestBase* test = new TestScaling();
  int failures = 0;
  test->RunTests(&failures);
  delete test;

  ASSERT_EQ(failures, 0);
}

#ifdef XP_WIN
TEST(Moz2D, FontDescriptorsAreLocalFiles)
{
  const auto isValid = [](const std::wstring& aPath, size_t aBytesCut = 0) {
    std::string result;
    uint32_t index = 0;
    return mozilla::gfx::Factory::ValidateUnscaledFontDescriptor(
        mozilla::gfx::FontType::DWRITE,
        reinterpret_cast<const uint8_t*>(aPath.data()),
        aPath.size() * sizeof(wchar_t) - aBytesCut, result, index);
  };
  using namespace std::string_literals;

  EXPECT_TRUE(isValid(L"C:\\WINDOWS\\FONTS\\ARIAL.TTF\0"s));
  EXPECT_TRUE(isValid(L"d:/a.ttf\0"s));
  EXPECT_FALSE(isValid(L"\\\\server\\share\\a.ttf\0"s));
  EXPECT_FALSE(isValid(L"//server/share/a.ttf\0"s));
  EXPECT_FALSE(isValid(L"\\\\?\\C:\\a.ttf\0"s));
  EXPECT_FALSE(isValid(L"C:\\COM1\0"s));
  EXPECT_FALSE(isValid(L"C:\\WINDOWS\\FONTS\\NUL\0"s));
  EXPECT_FALSE(isValid(L"C:a.ttf\0"s));
  EXPECT_FALSE(isValid(L"C:\\a.ttf"s));
  EXPECT_FALSE(isValid(L"C:\\a.ttf\0b\0"s));
  EXPECT_FALSE(isValid(L"C:\\a.ttf\0"s, 1));
  EXPECT_FALSE(isValid(L""s));
}
#elif defined(XP_DARWIN)
TEST(Moz2D, FontDescriptorsAreLocalFiles)
{
  const auto isValid = [](const std::string& aDescriptor, uint32_t aNameLen) {
    std::string result;
    return mozilla::gfx::Factory::ValidateUnscaledFontDescriptor(
        mozilla::gfx::FontType::MAC,
        reinterpret_cast<const uint8_t*>(aDescriptor.data()),
        aDescriptor.size(), result, aNameLen);
  };
  using namespace std::string_literals;

  EXPECT_TRUE(isValid("Arial/Library/Fonts/a.ttf", 5));
  EXPECT_TRUE(isValid("Arial", 5));
  EXPECT_FALSE(isValid("Arial", 6));
  EXPECT_FALSE(isValid("Ariala.ttf", 5));
  EXPECT_FALSE(isValid("Arial/a\0.ttf"s, 5));
  EXPECT_FALSE(isValid("Arial/\xff", 5));
  EXPECT_FALSE(isValid("", 0));
}
#endif
