/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

#include "gtest/gtest.h"
#include "nsGNOMEShellSearchProvider.h"

static bool IsRegistered(GDBusConnection* aConnection) {
  GDBusInterfaceInfo info{-1,
                          const_cast<char*>("org.gnome.Shell.SearchProvider2")};
  guint id =
      g_dbus_connection_register_object(aConnection, GetDBusObjectPath(), &info,
                                        nullptr, nullptr, nullptr, nullptr);
  if (id) {
    g_dbus_connection_unregister_object(aConnection, id);
  }
  return !id;
}

TEST(GNOMEShellSearchProvider, ShutdownBeforeTheNameIsAcquired)
{
  GInputStream* input = g_memory_input_stream_new();
  GOutputStream* output = g_memory_output_stream_new_resizable();
  GIOStream* stream = g_simple_io_stream_new(input, output);
  RefPtr<GDBusConnection> connection = dont_AddRef(
      g_dbus_connection_new_sync(stream, nullptr, G_DBUS_CONNECTION_FLAGS_NONE,
                                 nullptr, nullptr, nullptr));
  g_object_unref(stream);
  g_object_unref(output);
  g_object_unref(input);
  ASSERT_TRUE(connection);

  nsGNOMEShellSearchProvider provider;
  provider.OnBusAcquired(connection);
  EXPECT_TRUE(IsRegistered(connection));

  provider.Shutdown();
  EXPECT_FALSE(IsRegistered(connection));
}
