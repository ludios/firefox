/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! Hashes for the DOM-maintained filter of local names, classes and
//! null-namespace attribute names in an element's DOM subtree, including itself.
//! Shadow-tree contents are not included. This is separate from the ancestor
//! bloom and the wider, lazily constructed `RelativeSelectorFilterMap`.
//!
//! Required hashes can be OR'd together: `(filter & hashes) == hashes` means
//! that a match remains possible. Zero never rejects. Removed names may leave
//! stale bits, so a hit cannot prove that a selector matches.

use crate::attr::CaseSensitivity;
use crate::parser::{Component, SelectorImpl};
use precomputed_hash::PrecomputedHash;

/// Turn a 32-bit atom hash into the bits it occupies in the subtree filter
/// (k = 2 hash functions).
///
/// This must match `AttrArray::HashForBloomFilter` exactly, or lookups will
/// reject subtrees that do contain the name we're looking for.
#[inline]
pub fn hash_for_subtree_filter(hash: u32) -> u64 {
    (1 << (hash >> 26)) | (1 << ((hash >> 20) & 63))
}

/// Returns two sets of hashes, at least one of which is in the filter of any element that a
/// compound selector could match: the second one has the lower-case names, which are used to match
/// HTML elements. They are 0 if we know no name that such an element has.
pub fn compound_hashes<'a, Impl: SelectorImpl>(
    compound: impl Iterator<Item = &'a Component<Impl>>,
    class_case_sensitivity: CaseSensitivity,
) -> (u64, u64) {
    compound
        .map(|component| component_hashes(component, class_case_sensitivity))
        .fold((0, 0), |a, b| (a.0 | b.0, a.1 | b.1))
}

/// Same as `compound_hashes`, for a single component.
pub fn component_hashes<Impl: SelectorImpl>(
    component: &Component<Impl>,
    class_case_sensitivity: CaseSensitivity,
) -> (u64, u64) {
    let (name, lower_name) = match *component {
        // The filter can only be used for classes when case sensitive.
        Component::Class(ref class) if class_case_sensitivity == CaseSensitivity::CaseSensitive => {
            (class.precomputed_hash(), class.precomputed_hash())
        },
        Component::LocalName(ref local_name) => (
            local_name.name.precomputed_hash(),
            local_name.lower_name.precomputed_hash(),
        ),
        Component::Is(ref list) | Component::Where(ref list) => {
            return list
                .slice()
                .iter()
                .map(|selector| compound_hashes(selector.iter(), class_case_sensitivity))
                .reduce(|a, b| (a.0 & b.0, a.1 & b.1))
                .unwrap_or((0, 0));
        },
        Component::AttributeOther(ref attr) if attr.namespace.is_some() => return (0, 0),
        ref other => match other.attribute_local_names() {
            Some((name, lower_name)) => (name.precomputed_hash(), lower_name.precomputed_hash()),
            None => return (0, 0),
        },
    };
    (
        hash_for_subtree_filter(name),
        hash_for_subtree_filter(lower_name),
    )
}
