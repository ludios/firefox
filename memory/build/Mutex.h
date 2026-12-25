/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#ifndef Mutex_h
#define Mutex_h

#if defined(XP_WIN)
#  include <windows.h>
#else
#  include <pthread.h>
#endif
#if defined(XP_DARWIN)
#  include <os/lock.h>
#endif

#include "mozilla/Assertions.h"
#include "mozilla/Attributes.h"
#if defined(XP_WIN) || defined(XP_LINUX)
#  include "mozilla/PlatformMutex.h"
#endif
#include "mozilla/ThreadSafety.h"

#if defined(__x86_64__) && !defined(MOZ_TSAN) && \
    (defined(XP_WIN) || (defined(XP_LINUX) && !defined(ANDROID)))
#  define MOZ_BIASED_MUTEX
#  include <atomic>
#  include <stdint.h>
#  include "mozilla/Futex.h"
#endif

#if defined(XP_DARWIN)
// For information about the following undocumented flags and functions see
// https://github.com/apple/darwin-xnu/blob/main/bsd/sys/ulock.h and
// https://github.com/apple/darwin-libplatform/blob/main/private/os/lock_private.h
#  define OS_UNFAIR_LOCK_DATA_SYNCHRONIZATION (0x00010000)
#  define OS_UNFAIR_LOCK_ADAPTIVE_SPIN (0x00040000)

extern "C" {

typedef uint32_t os_unfair_lock_options_t;
OS_UNFAIR_LOCK_AVAILABILITY
OS_EXPORT OS_NOTHROW OS_NONNULL_ALL void os_unfair_lock_lock_with_options(
    os_unfair_lock_t lock, os_unfair_lock_options_t options);
}
#endif  // defined(XP_DARWIN)

// Mutexes are based on spinlocks.  We can't use normal pthread spinlocks in all
// places, because they require malloc()ed memory, which causes bootstrapping
// issues in some cases.  We also can't use non-constexpr constructors, because
// for statics, they would fire after the first use of malloc, resetting the
// locks.
//
// A constexpr constructor is provided so that Mutex can be part of something
// that is constinit, but the mutex won't be initialised, you must still
// call Init() before the mutex can be used.
struct MOZ_CAPABILITY("mutex") Mutex
#if defined(XP_WIN) || defined(XP_LINUX)
    : private mozilla::detail::MutexImpl
#endif
{
#if defined(XP_DARWIN)
  os_unfair_lock mMutex = OS_UNFAIR_LOCK_INIT;
#elif !defined(XP_WIN) && !defined(XP_LINUX)
  pthread_mutex_t mMutex = PTHREAD_MUTEX_INITIALIZER;
#endif

#ifdef MOZ_DEBUG
  bool mInitialised = false;

  // Called by StaticMutex
  explicit constexpr Mutex(bool aInitialised) : mInitialised(aInitialised) {}
#else
  explicit constexpr Mutex(bool aIgnored) {}
#endif

  // Although a constexpr constructor is provided, it will not initialise the
  // mutex and calling Init() is required.
  constexpr Mutex() = default;

  // (Re-)initializes a mutex. Returns whether initialization succeeded.
  inline bool Init() {
#ifdef MOZ_DEBUG
    mInitialised = true;
#endif
#if defined(XP_WIN) || defined(XP_LINUX)
    reset();
    return true;
#elif defined(XP_DARWIN)
    mMutex = OS_UNFAIR_LOCK_INIT;
#else
    if (pthread_mutex_init(&mMutex, nullptr) != 0) {
      return false;
    }
#endif
    return true;
  }

  inline void Lock() MOZ_CAPABILITY_ACQUIRE() {
    MOZ_ASSERT(mInitialised);

#if defined(XP_WIN) || defined(XP_LINUX)
    mozilla::detail::MutexImpl::lock();
#elif defined(XP_DARWIN)
    // We rely on a non-public function to improve performance here.
    // The OS_UNFAIR_LOCK_DATA_SYNCHRONIZATION flag informs the kernel that
    // the calling thread is able to make progress even in absence of actions
    // from other threads and the OS_UNFAIR_LOCK_ADAPTIVE_SPIN one causes the
    // kernel to spin on a contested lock if the owning thread is running on
    // the same physical core (presumably only on x86 CPUs given that ARM
    // macs don't have cores capable of SMT).
    os_unfair_lock_lock_with_options(
        &mMutex,
        OS_UNFAIR_LOCK_DATA_SYNCHRONIZATION | OS_UNFAIR_LOCK_ADAPTIVE_SPIN);
#else
    pthread_mutex_lock(&mMutex);
#endif
  }

  [[nodiscard]] bool TryLock() MOZ_TRY_ACQUIRE(true);

  inline void Unlock() MOZ_CAPABILITY_RELEASE() {
    MOZ_ASSERT(mInitialised);

#if defined(XP_WIN) || defined(XP_LINUX)
    mozilla::detail::MutexImpl::unlock();
#elif defined(XP_DARWIN)
    os_unfair_lock_unlock(&mMutex);
#else
    pthread_mutex_unlock(&mMutex);
#endif
  }

#if defined(XP_DARWIN)
  static bool SpinInKernelSpace();
  static const bool gSpinInKernelSpace;
#endif  // XP_DARWIN
};

// Mutex that can be used for static initialization.
struct MOZ_CAPABILITY("mutex") StaticMutex : public Mutex {
  constexpr StaticMutex() : Mutex(true) {}
};

#ifdef XP_WIN
typedef DWORD ThreadId;
inline ThreadId GetThreadId() { return GetCurrentThreadId(); }
inline bool ThreadIdEqual(ThreadId a, ThreadId b) { return a == b; }
#else
typedef pthread_t ThreadId;
inline ThreadId GetThreadId() { return pthread_self(); }
inline bool ThreadIdEqual(ThreadId a, ThreadId b) {
  return pthread_equal(a, b);
}
#endif

// The mutex of an arena.
//
// Almost all uses of most arenas come from the thread that created them, so the
// mutex is biased towards that thread, its owner: while mBiased is true, the
// owner locks with a plain store to mOwnerHolds instead of the atomic
// read-modify-write operations that locking and unlocking a Mutex take. Each of
// those has to wait until all the earlier stores have reached the cache. Where
// MOZ_BIASED_MUTEX isn't defined, or the kernel lacks what InitBias() needs,
// this is only a Mutex.
//
// Any other thread locks the Mutex, clears mBiased if it is set, and then has
// to make sure that it and the owner can't have missed each other's store. The
// owner doesn't pay for that with a memory barrier: the other thread makes all
// of the process's threads execute one, and then waits until the owner doesn't
// hold the lock. That is slow, so the owner has to use the Mutex for a while
// before it may take the bias back.
//
// The Mutex is a private base because locking only that wouldn't keep the owner
// out.
class MOZ_CAPABILITY("mutex") MaybeMutex : private Mutex {
 public:
  enum DoLock {
    MUST_LOCK,
    AVOID_LOCK_UNSAFE,
  };

  bool Init(DoLock aDoLock) {
    mDoLock = aDoLock;
#ifdef MOZ_DIAGNOSTIC_ASSERT_ENABLED
    mThreadId = GetThreadId();
#endif
#ifdef MOZ_BIASED_MUTEX
    if (sCanBias) {
      mOwner = CurrentThread();
      mBiased.store(true, std::memory_order_relaxed);
    }
#endif
    return Mutex::Init();
  }

#ifdef MOZ_BIASED_MUTEX
  // To be called before the first arena is created.
  static void InitBias();

  // For tests.
  bool IsBiased() const { return mBiased.load(std::memory_order_relaxed); }
#endif

#ifndef XP_WIN
  // Re initialise after fork(), assumes that mDoLock is already initialised.
  void Reinit(pthread_t aForkingThread) {
    if (mDoLock == MUST_LOCK) {
      Mutex::Init();
#  ifdef MOZ_BIASED_MUTEX
      mOwnerHolds.mValue.store(0, std::memory_order_relaxed);
#  endif
      return;
    }
#  ifdef MOZ_DEBUG
    // If this is an eluded lock we can only safely re-initialise it if the
    // thread that called fork is the one that owns the lock.
    if (pthread_equal(mThreadId, aForkingThread)) {
      mThreadId = GetThreadId();
      Mutex::Init();
    } else {
      // We can't guantee that whatever resource this lock protects (probably a
      // jemalloc arena) is in a consistent state.
      mDeniedAfterFork = true;
    }
#  endif
  }
#endif

  inline void Lock() MOZ_CAPABILITY_ACQUIRE() {
    if (!ShouldLock()) {
      return;
    }
#ifdef MOZ_BIASED_MUTEX
    if (mOwner == CurrentThread()) {
      MOZ_DIAGNOSTIC_ASSERT(!mOwnerHolds.mValue.load(std::memory_order_relaxed),
                            "This thread already holds the lock");
      if (MOZ_LIKELY(mBiased.load(std::memory_order_relaxed))) {
        mOwnerHolds.mValue.store(1, std::memory_order_relaxed);
        // The CPU may still do the load before the store. See Revoke().
        std::atomic_signal_fence(std::memory_order_seq_cst);
        if (MOZ_LIKELY(mBiased.load(std::memory_order_acquire))) {
          return;
        }
        UnlockBiased();
      }
      Mutex::Lock();
      if (++mOwnerLocks == kOwnerLocksBeforeBias) {
        Bias();
      }
      return;
    }
#endif
    Mutex::Lock();
#ifdef MOZ_BIASED_MUTEX
    mOwnerLocks = 0;
    if (MOZ_UNLIKELY(mBiased.load(std::memory_order_relaxed))) {
      Revoke();
    }
#endif
  }

  inline void Unlock() MOZ_CAPABILITY_RELEASE() {
    if (!ShouldLock()) {
      return;
    }
#ifdef MOZ_BIASED_MUTEX
    if (mOwner == CurrentThread() &&
        mOwnerHolds.mValue.load(std::memory_order_relaxed)) {
      UnlockBiased();
      return;
    }
#endif
    Mutex::Unlock();
  }

  // Return true if we can use this resource from this thread, either because
  // we'll use the lock or because this is the only thread that will access the
  // protected resource.
#ifdef MOZ_DIAGNOSTIC_ASSERT_ENABLED
  bool SafeOnThisThread() const {
    return mDoLock == MUST_LOCK || ThreadIdEqual(GetThreadId(), mThreadId);
  }
#endif

  bool LockIsEnabled() const { return mDoLock == MUST_LOCK; }

 private:
  bool ShouldLock() {
#ifndef XP_WIN
    MOZ_ASSERT(!mDeniedAfterFork);
#endif

    if (mDoLock == MUST_LOCK) {
      return true;
    }

    MOZ_ASSERT(SafeOnThisThread());
    return false;
  }

#ifdef MOZ_BIASED_MUTEX
  // Taking the bias away costs a few microseconds, so there should be enough
  // uses by the owner in between to make up for it.
  static constexpr uint32_t kOwnerLocksBeforeBias = 1024;

  static bool sCanBias;

  // Differs between all threads that are alive. A new thread may get the value
  // of one that has exited, and is the owner of its arenas then.
  static uintptr_t CurrentThread() {
#  ifdef XP_WIN
    return reinterpret_cast<uintptr_t>(NtCurrentTeb());
#  else
    return reinterpret_cast<uintptr_t>(__builtin_thread_pointer());
#  endif
  }

  void UnlockBiased() {
    const bool biased = mBiased.load(std::memory_order_relaxed);
    // As with a Mutex, this has to be the last access to the memory: whoever
    // gets the lock next may delete the arena. So the owner can't look at
    // mBiased again, and may miss that it should wake a thread. See Revoke().
    // wake() only uses the address.
    mOwnerHolds.mValue.store(0, std::memory_order_release);
    if (MOZ_UNLIKELY(!biased)) {
      mOwnerHolds.wake();
    }
  }

  // Called by the owner, with the Mutex locked. Unlocks the Mutex, and holds
  // the lock by way of the bias instead.
  void Bias();
  // Called by any other thread, with the Mutex locked. Returns when the owner
  // doesn't hold the lock and can only get it by locking the Mutex.
  void Revoke();

  // The CurrentThread() of the thread that called Init(), or 0 if there can't
  // be a bias. Written only by Init().
  uintptr_t mOwner = 0;
  // Written only by the owner, and in the child after fork().
  mozilla::SmallFutex mOwnerHolds;
  // Written only by Init() and with the Mutex locked.
  std::atomic<bool> mBiased{false};
  // How often the owner locked the Mutex since it last had the bias or another
  // thread locked the Mutex. Accessed only with the Mutex locked.
  uint32_t mOwnerLocks = 0;
#endif

  DoLock mDoLock = MUST_LOCK;
#ifdef MOZ_DIAGNOSTIC_ASSERT_ENABLED
  ThreadId mThreadId;
#endif
#if (!defined(XP_WIN) && defined(DEBUG))
  bool mDeniedAfterFork = false;
#endif
};

template <typename T>
struct MOZ_SCOPED_CAPABILITY MOZ_RAII AutoLock {
  explicit AutoLock(T& aMutex) MOZ_CAPABILITY_ACQUIRE(aMutex) : mMutex(aMutex) {
    mMutex.Lock();
  }

  ~AutoLock() MOZ_CAPABILITY_RELEASE() { mMutex.Unlock(); }

  AutoLock(const AutoLock&) = delete;
  AutoLock(AutoLock&&) = delete;

 private:
  T& mMutex;
};

using MutexAutoLock = AutoLock<Mutex>;

using MaybeMutexAutoLock = AutoLock<MaybeMutex>;

extern StaticMutex gInitLock MOZ_UNANNOTATED;

#endif
