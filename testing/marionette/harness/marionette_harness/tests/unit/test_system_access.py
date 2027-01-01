# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

import os
from unittest import mock

from marionette_driver.errors import UnsupportedOperationException
from marionette_harness import MarionetteTestCase


class TestWithoutSystemAccess(MarionetteTestCase):
    def setUp(self):
        super().setUp()

        self.marionette.quit()
        with mock.patch.dict(os.environ, {"MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "0"}):
            self.marionette.start_session()

    def tearDown(self):
        self.marionette.quit(in_app=False, clean=True)

        super().tearDown()

    def test_system_sandbox(self):
        with self.assertRaises(UnsupportedOperationException):
            self.marionette.execute_script("return 1", sandbox="system")
        with self.assertRaises(UnsupportedOperationException):
            self.marionette.execute_async_script("arguments[0](1)", sandbox="system")

        for sandbox in [None, "default", "other"]:
            self.assertEqual(
                self.marionette.execute_script("return 1", sandbox=sandbox), 1
            )

    def test_reftest(self):
        with self.assertRaises(UnsupportedOperationException):
            self.marionette._send_message("reftest:setup", {"screenshot": "always"})
