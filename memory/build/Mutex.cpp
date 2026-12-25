/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "Mutex.h"

#include <errno.h>

#include "mozilla/Assertions.h"
#include "mozilla/Atomics.h"

#if defined(MOZ_BIASED_MUTEX) && defined(XP_LINUX)
#  include <sys/syscall.h>
#  include <unistd.h>

// Older kernel headers lack these.
#  ifndef __NR_membarrier
#    define __NR_membarrier 324
#  endif
static constexpr int kMembarrierPrivateExpedited = 1 << 3;
static constexpr int kMembarrierRegisterPrivateExpedited = 1 << 4;
#endif

bool Mutex::TryLock() {
  MOZ_ASSERT(mInitialised);

#if defined(XP_WIN) || defined(XP_LINUX)
  return mozilla::detail::MutexImpl::tryLock();
#elif defined(XP_DARWIN)
  return os_unfair_lock_trylock(&mMutex);
#else
  switch (pthread_mutex_trylock(&mMutex)) {
    case 0:
      return true;
    case EBUSY:
      return false;
    default:
      MOZ_CRASH("pthread_mutex_trylock error.");
  }
#endif
}

#ifdef MOZ_BIASED_MUTEX

bool MaybeMutex::sCanBias = false;

// The callers of malloc() and free() may still need the last error.
class MOZ_RAII AutoKeepError {
#  ifdef XP_WIN
  const DWORD mError = GetLastError();

 public:
  ~AutoKeepError() { SetLastError(mError); }
#  else
  const int mError = errno;

 public:
  ~AutoKeepError() { errno = mError; }
#  endif
};

void MaybeMutex::InitBias() {
#  ifdef XP_WIN
  sCanBias = true;
#  else
  AutoKeepError keepError;
  sCanBias =
      syscall(__NR_membarrier, kMembarrierRegisterPrivateExpedited, 0) == 0;
#  endif
}

// Makes all running threads of the process execute a memory barrier. The others
// already did, when they stopped running.
static void ProcessWideMemoryBarrier() {
#  ifdef XP_WIN
  FlushProcessWriteBuffers();
#  else
  while (syscall(__NR_membarrier, kMembarrierPrivateExpedited, 0) != 0) {
    // The kernel allocates a little memory for this.
    MOZ_RELEASE_ASSERT(errno == ENOMEM);
  }
#  endif
}

void MaybeMutex::Bias() MOZ_NO_THREAD_SAFETY_ANALYSIS {
  mOwnerLocks = 0;
  mOwnerHolds.mValue.store(1, std::memory_order_relaxed);
  mBiased.store(true, std::memory_order_relaxed);
  Mutex::Unlock();
}

void MaybeMutex::Revoke() {
  AutoKeepError keepError;

  mBiased.store(false, std::memory_order_seq_cst);
  // If the owner is about to lock, then after this barrier either it sees that
  // the bias is gone, or this thread sees that it holds the lock.
  ProcessWideMemoryBarrier();

  for (uint32_t i = 0; i < 100; i++) {
    if (!mOwnerHolds.mValue.load(std::memory_order_acquire)) {
      return;
    }
    mozilla::cpu_pause();
  }
  // The owner doesn't wake this thread if it was already past its look at
  // mBiased in UnlockBiased(), so don't wait for that alone.
  const auto timeout = mozilla::TimeDuration::FromMilliseconds(1);
  while (mOwnerHolds.mValue.load(std::memory_order_acquire)) {
    (void)mOwnerHolds.wait(1, &timeout);
  }
}

#endif  // MOZ_BIASED_MUTEX
