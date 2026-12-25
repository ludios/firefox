// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#![cfg(feature = "with_gecko")]

#[macro_use]
mod macros;

mod boolean;
mod counter;
mod custom_distribution;
mod datetime;
mod denominator;
mod event;
mod labeled;
mod memory_distribution;
mod numerator;
mod object;
mod ping;
mod quantity;
mod rate;
mod string;
mod string_list;
mod text;
mod timespan;
mod timing_distribution;
mod url;
mod uuid;

/// Whether these functions record anything. See `update_recording()` in
/// `fog_control`.
fn is_recording() -> bool {
    static_prefs::pref!("telemetry.fog.recording")
}

/// The ID that looking up a label gives while nothing is recorded.
const NOT_RECORDED_ID: u32 = 0;

/// The ID of the timers that are started while nothing is recorded.
///
/// Not 0, which callers use for "no timer". JS numbers can hold it exactly.
const NOT_RECORDED_TIMER_ID: u64 = (1 << 53) - 1;
