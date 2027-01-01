/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include <string>

#include "broker/SandboxBroker.h"
#include "broker/SandboxBrokerPolicyFactory.h"
#include "gtest/gtest.h"
#include "mozilla/Preferences.h"
#include "nsAppDirectoryServiceDefs.h"
#include "nsDirectoryServiceUtils.h"
#include "nsIFile.h"
#include "nsPrintfCString.h"
#include "prenv.h"

namespace mozilla {

static const int MAY_ACCESS = SandboxBroker::MAY_ACCESS;
static const int MAY_READ = SandboxBroker::MAY_READ;
static const int MAY_WRITE = SandboxBroker::MAY_WRITE;
// static const int MAY_CREATE = SandboxBroker::MAY_CREATE;
// static const int RECURSIVE = SandboxBroker::RECURSIVE;
static const int FORCE_DENY = SandboxBroker::FORCE_DENY;
static const auto AddAlways = SandboxBroker::Policy::AddAlways;

TEST(SandboxBrokerPolicyLookup, Simple)
{
  SandboxBroker::Policy p;
  p.AddPath(MAY_READ, "/dev/urandom", AddAlways);

  EXPECT_NE(0, p.Lookup("/dev/urandom")) << "Added path not found.";
  EXPECT_EQ(MAY_ACCESS | MAY_READ, p.Lookup("/dev/urandom"))
      << "Added path found with wrong perms.";
  EXPECT_EQ(0, p.Lookup("/etc/passwd")) << "Non-added path was found.";
}

TEST(SandboxBrokerPolicyLookup, CopyCtor)
{
  SandboxBroker::Policy psrc;
  psrc.AddPath(MAY_READ | MAY_WRITE, "/dev/null", AddAlways);
  SandboxBroker::Policy pdst(psrc);
  psrc.AddPath(MAY_READ, "/dev/zero", AddAlways);
  pdst.AddPath(MAY_READ, "/dev/urandom", AddAlways);

  EXPECT_EQ(MAY_ACCESS | MAY_READ | MAY_WRITE, psrc.Lookup("/dev/null"))
      << "Common path absent in copy source.";
  EXPECT_EQ(MAY_ACCESS | MAY_READ | MAY_WRITE, pdst.Lookup("/dev/null"))
      << "Common path absent in copy destination.";

  EXPECT_EQ(MAY_ACCESS | MAY_READ, psrc.Lookup("/dev/zero"))
      << "Source-only path is absent.";
  EXPECT_EQ(0, pdst.Lookup("/dev/zero"))
      << "Source-only path is present in copy destination.";

  EXPECT_EQ(0, psrc.Lookup("/dev/urandom"))
      << "Destination-only path is present in copy source.";
  EXPECT_EQ(MAY_ACCESS | MAY_READ, pdst.Lookup("/dev/urandom"))
      << "Destination-only path is absent.";

  EXPECT_EQ(0, psrc.Lookup("/etc/passwd"))
      << "Non-added path is present in copy source.";
  EXPECT_EQ(0, pdst.Lookup("/etc/passwd"))
      << "Non-added path is present in copy source.";
}

TEST(SandboxBrokerPolicyLookup, Recursive)
{
  SandboxBroker::Policy psrc;
  psrc.AddPath(MAY_READ | MAY_WRITE, "/dev/null", AddAlways);
  psrc.AddPath(MAY_READ, "/dev/zero", AddAlways);
  psrc.AddPath(MAY_READ, "/dev/urandom", AddAlways);

  EXPECT_EQ(MAY_ACCESS | MAY_READ | MAY_WRITE, psrc.Lookup("/dev/null"))
      << "Basic path is present.";
  EXPECT_EQ(MAY_ACCESS | MAY_READ, psrc.Lookup("/dev/zero"))
      << "Basic path has no extra flags";

  psrc.AddTree(MAY_READ | MAY_WRITE, "/dev/");

  EXPECT_EQ(MAY_ACCESS | MAY_READ | MAY_WRITE, psrc.Lookup("/dev/random"))
      << "Permission via recursive dir.";
  EXPECT_EQ(MAY_ACCESS | MAY_READ | MAY_WRITE, psrc.Lookup("/dev/sd/0"))
      << "Permission via recursive dir, nested deeper";
  EXPECT_EQ(0, psrc.Lookup("/dev/sd/0/")) << "Invalid path format.";
  EXPECT_EQ(0, psrc.Lookup("/usr/dev/sd")) << "Match must be a prefix.";

  psrc.AddTree(MAY_READ, "/dev/sd/");
  EXPECT_EQ(MAY_ACCESS | MAY_READ | MAY_WRITE, psrc.Lookup("/dev/sd/0"))
      << "Extra permissions from parent path granted.";
  EXPECT_EQ(0, psrc.Lookup("/dev/..")) << "Refuse attempted subdir escape.";

  psrc.AddTree(MAY_READ, "/tmp");
  EXPECT_EQ(MAY_ACCESS | MAY_READ, psrc.Lookup("/tmp/good/a"))
      << "Check whether dir add with no trailing / was sucessful.";
  EXPECT_EQ(0, psrc.Lookup("/tmp_good_but_bad"))
      << "Enforce terminator on directories.";
  EXPECT_EQ(0, psrc.Lookup("/tmp/."))
      << "Do not allow opening a directory handle.";
}

TEST(SandboxBrokerPolicyLookup, Empty)
{
  SandboxBroker::Policy p;
  p.AddDynamic(MAY_READ, "");
  EXPECT_EQ(0, p.Lookup("/etc/passwd")) << "An empty path matched another one.";
}

TEST(SandboxBrokerPolicyLookup, FileProcess)
{
  Preferences::SetInt("security.sandbox.content.level", 6);
  SandboxBrokerPolicyFactory factory;
  auto p = factory.GetContentPolicy(getpid(), /* aFileProcess */ true);
  Preferences::ClearUser("security.sandbox.content.level");
  ASSERT_TRUE(p);

  const nsPrintfCString maps("/proc/%d/maps", getpid());
  for (const char* path :
       {"/etc/passwd", "/some/file", "/process", "/proc/cpuinfo", maps.get()}) {
    EXPECT_EQ(MAY_ACCESS | MAY_READ, p->Lookup(path)) << path;
  }
  for (const char* path : {"/proc", "/proc/self/mem", "/proc/self/fd/5",
                           "/proc/1/environ", "/dev/fd/5"}) {
    EXPECT_NE(0, p->Lookup(path) & FORCE_DENY) << path;
  }
}

TEST(SandboxBrokerPolicyLookup, ProfileInAllowedDir)
{
  nsCOMPtr<nsIFile> profileDir;
  ASSERT_TRUE(NS_SUCCEEDED(NS_GetSpecialDirectory(NS_APP_USER_PROFILE_50_DIR,
                                                  getter_AddRefs(profileDir))));
  ASSERT_TRUE(NS_SUCCEEDED(profileDir->Normalize()));
  nsAutoCString profilePath;
  ASSERT_TRUE(NS_SUCCEEDED(profileDir->GetNativePath(profilePath)));
  const std::string profile(profilePath.get());

  // $XDG_CONFIG_HOME is a link to the directory that the profile is in.
  char tmpl[] = "/tmp/sandboxpolicy.XXXXXX";
  ASSERT_NE(mkdtemp(tmpl), nullptr) << strerror(errno);
  const std::string link = std::string(tmpl) + "/config";
  const std::string config(profile, 0, profile.rfind('/'));
  ASSERT_EQ(symlink(config.c_str(), link.c_str()), 0) << strerror(errno);
  const nsAutoCString oldConfigHome(PR_GetEnv("XDG_CONFIG_HOME"));
  setenv("XDG_CONFIG_HOME", link.c_str(), 1);

  Preferences::SetInt("security.sandbox.content.level", 6);
  SandboxBrokerPolicyFactory factory;
  auto web = factory.GetContentPolicy(getpid(), /* aFileProcess */ false);
  auto file = factory.GetContentPolicy(getpid(), /* aFileProcess */ true);
  Preferences::ClearUser("security.sandbox.content.level");
  if (oldConfigHome.IsEmpty()) {
    unsetenv("XDG_CONFIG_HOME");
  } else {
    setenv("XDG_CONFIG_HOME", oldConfigHome.get(), 1);
  }
  EXPECT_EQ(unlink(link.c_str()), 0);
  EXPECT_EQ(rmdir(tmpl), 0);
  ASSERT_TRUE(web);
  ASSERT_TRUE(file);

  for (const std::string& path :
       {link + "/mozilla", link + "/mozilla/x", config + "/mozilla",
        config + "/mozilla/x", profile, profile + "/key4.db"}) {
    EXPECT_NE(0, web->Lookup(path.c_str()) & FORCE_DENY) << path;
    EXPECT_EQ(MAY_ACCESS | MAY_READ, file->Lookup(path.c_str())) << path;
  }
  for (const std::string& path :
       {link + "/gtk-3.0/settings.ini", profile + "/chrome/userContent.css",
        profile + "/extensions/a.xpi"}) {
    EXPECT_EQ(MAY_ACCESS | MAY_READ, web->Lookup(path.c_str())) << path;
  }
}

}  // namespace mozilla
