/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! Style invalidation due to document state changes.

use crate::AllocErr;
use crate::dom::{TElement, TNode};
use crate::invalidation::element::state_and_attributes;
use crate::selector_map::{SelectorMap, SelectorMapEntry};
use crate::selector_parser::SelectorImpl;
use crate::stylist::CascadeData;
use dom::DocumentState;
use selectors::matching::{
    MatchingContext, MatchingForInvalidation, MatchingMode, NeedsSelectorFlags, QuirksMode,
    SelectorCaches, VisitedHandlingMode, matches_selector,
};
use selectors::parser::{Selector, SelectorIter};

/// A struct holding the members necessary to invalidate document state
/// selectors.
#[derive(Debug)]
pub struct InvalidationMatchingData {
    /// The document state that has changed, which makes it always match.
    pub document_state: DocumentState,
}

impl Default for InvalidationMatchingData {
    #[inline(always)]
    fn default() -> Self {
        Self {
            document_state: DocumentState::empty(),
        }
    }
}

/// A selector whose result may change with a document state.
#[derive(Clone)]
struct AffectedSelector {
    selector: Selector<SelectorImpl>,
    from_shadow_tree: bool,
}

impl SelectorMapEntry for AffectedSelector {
    fn selector(&self) -> SelectorIter<'_, SelectorImpl> {
        self.selector.iter()
    }
}

/// Invalidates the style of all elements under `root` (and of itself) that a
/// selector may match differently after `states_changed`.
///
/// Selectors depend on document states only rarely, and most elements aren't in
/// any of the buckets that those selectors are in. So looking up every element
/// is much faster than testing it against the start of each selector, as a
/// `TreeStyleInvalidator` would have to.
///
/// Returns whether any element was invalidated.
pub fn invalidate<'a, E>(
    root: E,
    document_rules: impl Iterator<Item = &'a CascadeData>,
    shadow_tree_rules: impl Iterator<Item = &'a CascadeData>,
    states_changed: DocumentState,
    quirks_mode: QuirksMode,
) -> Result<bool, AllocErr>
where
    E: TElement,
{
    let mut selectors = SelectorMap::new();
    let rules = document_rules
        .map(|rules| (rules, false))
        .chain(shadow_tree_rules.map(|rules| (rules, true)));
    for (rules, from_shadow_tree) in rules {
        for dependency in &rules.invalidation_map().document_state_selectors {
            if dependency.state.intersects(states_changed) {
                let selector = dependency.dependency.selector.clone();
                selectors.insert(
                    AffectedSelector {
                        selector,
                        from_shadow_tree,
                    },
                    quirks_mode,
                )?;
            }
        }
    }
    if selectors.is_empty() {
        return Ok(false);
    }

    let mut selector_caches = SelectorCaches::default();
    let mut context = MatchingContext::<E::Impl>::new_for_visited(
        MatchingMode::Normal,
        None,
        &mut selector_caches,
        VisitedHandlingMode::AllLinksVisitedAndUnvisited,
        quirks_mode,
        NeedsSelectorFlags::No,
        MatchingForInvalidation::No,
    );
    context.extra_data.invalidation_data.document_state = states_changed;
    Ok(invalidate_recursively(root, &selectors, &mut context))
}

fn invalidate_recursively<E>(
    element: E,
    selectors: &SelectorMap<AffectedSelector>,
    context: &mut MatchingContext<E::Impl>,
) -> bool
where
    E: TElement,
{
    let process_descendants = match element.borrow_data() {
        Some(data) => state_and_attributes::should_process_descendants(&data),
        None => return false,
    };

    let mut lookup_element = element;
    while lookup_element.implemented_pseudo_element().is_some()
        && let Some(originating) = lookup_element.pseudo_element_originating_element()
    {
        lookup_element = originating;
    }
    let found_none = selectors.lookup(lookup_element, context.quirks_mode(), None, |affected| {
        if !affected.from_shadow_tree {
            return !matches_selector(&affected.selector, 0, None, element, context);
        }
        // We don't know which shadow tree the selector is from, and so which
        // host to match it with. So test only whether shadow trees can style
        // the element at all.
        lookup_element.containing_shadow().is_none()
            && lookup_element.shadow_root().is_none()
            && lookup_element.assigned_slot().is_none()
    });
    if !found_none {
        state_and_attributes::invalidated_self(element);
    }

    let mut any_children_invalid = false;
    if process_descendants {
        for child in element.traversal_children() {
            if let Some(child) = child.as_element() {
                any_children_invalid |= invalidate_recursively(child, selectors, context);
            }
        }
    }
    if any_children_invalid {
        unsafe { element.set_dirty_descendants() }
    }

    !found_none || any_children_invalid
}
