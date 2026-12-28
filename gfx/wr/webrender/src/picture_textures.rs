/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

use std::mem;
use std::time::{Duration, Instant};
use smallvec::SmallVec;
use api::{ImageFormat, ImageBufferKind, DebugFlags, TextureCacheCategory};
use api::units::*;
use crate::device::TextureFilter;
use crate::internal_types::{
    CacheTextureId, TextureUpdateList, Swizzle, TextureCacheAllocInfo,
    TextureSource, FrameStamp, FrameId,
};
use crate::profiler::{self, TransactionProfile};
use crate::freelist::{FreeList, FreeListHandle, WeakFreeListHandle};

#[derive(Debug, PartialEq)]
#[cfg_attr(feature = "capture", derive(Serialize))]
#[cfg_attr(feature = "replay", derive(Deserialize))]
pub enum PictureCacheEntryMarker {}

malloc_size_of::malloc_size_of_is_0!(PictureCacheEntryMarker);

pub type PictureCacheTextureHandle = WeakFreeListHandle<PictureCacheEntryMarker>;

use std::cmp;

// Stores information related to a single entry in the texture
// cache. This is stored for each item whether it's in the shared
// cache or a standalone texture.
#[derive(Debug)]
#[cfg_attr(feature = "capture", derive(Serialize))]
#[cfg_attr(feature = "replay", derive(Deserialize))]
pub struct PictureCacheEntry {
    /// The last frame this item was requested for rendering.
    pub last_access: FrameStamp,
    /// The actual device texture ID this is part of.
    pub texture_id: CacheTextureId,
}

/// The textures used to hold picture cache tiles.
#[cfg_attr(feature = "capture", derive(Serialize))]
#[cfg_attr(feature = "replay", derive(Deserialize))]
struct PictureTexture {
    texture_id: CacheTextureId,
    size: DeviceIntSize,
    is_allocated: bool,
    last_frame_used: FrameId,
    /// When `gc` first saw this texture without a tile.
    #[cfg_attr(any(feature = "capture", feature = "replay"), serde(skip))]
    freed_at: Option<Instant>,
}

/// The textures used to hold picture cache tiles.
#[cfg_attr(feature = "capture", derive(Serialize))]
#[cfg_attr(feature = "replay", derive(Deserialize))]
pub struct PictureTextures {
    /// Current list of textures in the pool
    textures: Vec<PictureTexture>,
    /// Default tile size for content tiles
    default_tile_size: DeviceIntSize,
    /// Number of currently allocated textures in the pool
    allocated_texture_count: usize,
    /// Texture filter to use for picture cache textures
    filter: TextureFilter,
    /// How long `gc` keeps a texture for reuse after its tile was freed. The
    /// free textures kept for this reason never cover a larger area than the
    /// allocated ones.
    #[cfg_attr(any(feature = "capture", feature = "replay"), serde(skip))]
    retention: Duration,
    /// When `gc` has to run again even if no frame is built until then.
    #[cfg_attr(any(feature = "capture", feature = "replay"), serde(skip))]
    next_gc: Option<Instant>,

    debug_flags: DebugFlags,

    /// Cache of picture cache entries.
    cache_entries: FreeList<PictureCacheEntry, PictureCacheEntryMarker>,
    /// Strong handles for the picture_cache_entries FreeList.
    cache_handles: Vec<FreeListHandle<PictureCacheEntryMarker>>,

    now: FrameStamp,
}

impl PictureTextures {
    pub fn new(
        default_tile_size: DeviceIntSize,
        filter: TextureFilter,
        retention: Duration,
    ) -> Self {
        PictureTextures {
            textures: Vec::new(),
            default_tile_size,
            allocated_texture_count: 0,
            filter,
            retention,
            next_gc: None,
            debug_flags: DebugFlags::empty(),
            cache_entries: FreeList::new(),
            cache_handles: Vec::new(),
            now: FrameStamp::INVALID,
        }
    }

    pub fn begin_frame(&mut self, stamp: FrameStamp, pending_updates: &mut TextureUpdateList) {
        self.now = stamp;

        // Expire picture cache tiles that haven't been referenced in the last frame.
        // The picture cache code manually keeps tiles alive by calling `request` on
        // them if it wants to retain a tile that is currently not visible.
        self.expire_old_tiles(pending_updates);
    }

    pub fn default_tile_size(&self) -> DeviceIntSize {
        self.default_tile_size
    }

    pub fn update(
        &mut self,
        tile_size: DeviceIntSize,
        handle: &mut Option<PictureCacheTextureHandle>,
        next_texture_id: &mut CacheTextureId,
        pending_updates: &mut TextureUpdateList,
    ) {
        debug_assert!(self.now.is_valid());
        debug_assert!(tile_size.width > 0 && tile_size.height > 0);

        let need_alloc = match handle {
            None => true,
            Some(handle) => {
                // Check if the entry has been evicted.
                !self.entry_exists(&handle)
            },
        };

        if need_alloc {
            let new_handle = self.get_or_allocate_tile(
                tile_size,
                next_texture_id,
                pending_updates,
            );

            *handle = Some(new_handle);
        }

        assert!(handle.is_some(), "The handle should be valid picture cache handle now");
    }

    pub fn get_or_allocate_tile(
        &mut self,
        tile_size: DeviceIntSize,
        next_texture_id: &mut CacheTextureId,
        pending_updates: &mut TextureUpdateList,
    ) -> PictureCacheTextureHandle {
        let mut texture_id = None;
        self.allocated_texture_count += 1;

        for texture in &mut self.textures {
            if texture.size == tile_size && !texture.is_allocated {
                // Found a target that's not currently in use which matches. Update
                // the last_frame_used for GC purposes.
                texture.is_allocated = true;
                texture.last_frame_used = FrameId::INVALID;
                texture.freed_at = None;
                texture_id = Some(texture.texture_id);
                break;
            }
        }

        // Need to create a new render target and add it to the pool

        let texture_id = texture_id.unwrap_or_else(|| {
            let texture_id = *next_texture_id;
            next_texture_id.0 += 1;

            // Push a command to allocate device storage of the right size / format.
            let info = TextureCacheAllocInfo {
                target: ImageBufferKind::Texture2D,
                width: tile_size.width,
                height: tile_size.height,
                format: ImageFormat::RGBA8,
                filter: self.filter,
                is_shared_cache: false,
                has_depth: true,
                category: TextureCacheCategory::PictureTile,
            };

            pending_updates.push_alloc(texture_id, info);

            self.textures.push(PictureTexture {
                texture_id,
                is_allocated: true,
                size: tile_size,
                last_frame_used: FrameId::INVALID,
                freed_at: None,
            });

            texture_id
        });

        let cache_entry = PictureCacheEntry {
            last_access: self.now,
            texture_id,
        };

        // Add the cache entry to the picture_textures.cache_entries FreeList.
        let strong_handle = self.cache_entries.insert(cache_entry);
        let new_handle = strong_handle.weak();

        self.cache_handles.push(strong_handle);

        new_handle
    }

    pub fn free_tile(
        &mut self,
        id: CacheTextureId,
        current_frame_id: FrameId,
        pending_updates: &mut TextureUpdateList,
    ) {
        self.allocated_texture_count -= 1;

        let texture = self.textures
            .iter_mut()
            .find(|t| t.texture_id == id)
            .expect("bug: invalid texture id");

        assert!(texture.is_allocated);
        texture.is_allocated = false;

        assert_eq!(texture.last_frame_used, FrameId::INVALID);
        texture.last_frame_used = current_frame_id;

        if self.debug_flags.contains(
            DebugFlags::TEXTURE_CACHE_DBG |
            DebugFlags::TEXTURE_CACHE_DBG_CLEAR_EVICTED)
        {
            pending_updates.push_debug_clear(
                id,
                DeviceIntPoint::zero(),
                texture.size.width,
                texture.size.height,
            );
        }
    }

    pub fn request(&mut self, handle: &PictureCacheTextureHandle) -> bool {
        let entry = self.cache_entries.get_opt_mut(handle);
        let now = self.now;
        entry.map_or(true, |entry| {
            // If an image is requested that is already in the cache,
            // refresh the GPU cache data associated with this item.
            entry.last_access = now;
            false
        })
    }

    pub fn get_texture_source(&self, handle: &PictureCacheTextureHandle) -> TextureSource {
        let entry = self.cache_entries.get_opt(handle)
            .expect("BUG: was dropped from cache or not updated!");

        debug_assert_eq!(entry.last_access, self.now);

        TextureSource::TextureCache(entry.texture_id, Swizzle::default())
    }

    /// Expire picture cache tiles that haven't been referenced in the last frame.
    /// The picture cache code manually keeps tiles alive by calling `request` on
    /// them if it wants to retain a tile that is currently not visible.
    pub fn expire_old_tiles(&mut self, pending_updates: &mut TextureUpdateList) {
        for i in (0 .. self.cache_handles.len()).rev() {
            let evict = {
                let entry = self.cache_entries.get(
                    &self.cache_handles[i]
                );

                // This function is called at the beginning of the frame,
                // so we don't yet know which picture cache tiles will be
                // requested this frame. Therefore only evict picture cache
                // tiles which weren't requested in the *previous* frame.
                entry.last_access.frame_id() < self.now.frame_id() - 1
            };

            if evict {
                let handle = self.cache_handles.swap_remove(i);
                let entry = self.cache_entries.free(handle);
                self.free_tile(entry.texture_id, self.now.frame_id(), pending_updates);
            }
        }
    }

    pub fn clear(&mut self, pending_updates: &mut TextureUpdateList) {
        for handle in mem::take(&mut self.cache_handles) {
            let entry = self.cache_entries.free(handle);
            self.free_tile(entry.texture_id, self.now.frame_id(), pending_updates);
        }

        for texture in self.textures.drain(..) {
            pending_updates.push_free(texture.texture_id);
        }

        self.next_gc = None;
    }

    /// Free all the textures that are only kept for reuse.
    pub fn free_unused_textures(&mut self, pending_updates: &mut TextureUpdateList) {
        self.textures.retain(|texture| {
            if !texture.is_allocated {
                pending_updates.push_free(texture.texture_id);
            }
            texture.is_allocated
        });

        self.next_gc = None;
    }

    pub fn update_profile(&self, profile: &mut TransactionProfile) {
        profile.set(profiler::PICTURE_TILES, self.textures.len());
    }

    /// When `gc` has to be called again even if no frame is built until then,
    /// so that textures kept for reuse don't stay around in an idle window.
    pub fn next_gc(&self) -> Option<Instant> {
        self.next_gc
    }

    /// Simple garbage collect of picture cache tiles
    pub fn gc(
        &mut self,
        now: Instant,
        pending_updates: &mut TextureUpdateList,
    ) {
        self.next_gc = None;

        let mut allocated_area = 0;
        for texture in &mut self.textures {
            if texture.is_allocated {
                allocated_area += texture.size.to_i64().area();
            } else {
                texture.freed_at.get_or_insert(now);
            }
        }

        // Allow the picture cache pool to keep 25% of the current allocated tile count
        // as free textures to be reused. This ensures the allowed tile count is appropriate
        // based on current window size. More of them are kept for a short time, because tiles
        // are often needed again soon after others were freed, e.g. when switching tabs.
        let free_texture_count = self.textures.len() - self.allocated_texture_count;
        let allowed_retained_count = (self.allocated_texture_count as f32 * 0.25).ceil() as usize;
        let do_gc = free_texture_count > allowed_retained_count;

        if do_gc {
            // Sort the current pool by age, so that we remove oldest textures first
            self.textures.sort_unstable_by_key(|t| cmp::Reverse(t.last_frame_used));

            // We can't just use retain() because `PictureTexture` requires manual cleanup.
            let mut allocated_targets = SmallVec::<[PictureTexture; 32]>::new();
            let mut retained_targets = SmallVec::<[PictureTexture; 32]>::new();
            let mut retained_area = 0;
            let retention = self.retention;

            for target in self.textures.drain(..) {
                if target.is_allocated {
                    // Allocated targets can't be collected
                    allocated_targets.push(target);
                    continue;
                }

                let area = target.size.to_i64().area();
                let is_recent = target.freed_at.is_some_and(|freed_at| {
                    now.saturating_duration_since(freed_at) < retention
                }) && retained_area + area <= allocated_area;

                if retained_targets.len() < allowed_retained_count || is_recent {
                    // Retain the most recently used targets up to the allowed count
                    retained_area += area;
                    retained_targets.push(target);
                } else {
                    // The rest of the targets get freed
                    assert_ne!(target.last_frame_used, FrameId::INVALID);
                    pending_updates.push_free(target.texture_id);
                }
            }

            if retained_targets.len() > allowed_retained_count {
                self.next_gc = retained_targets.iter()
                    .filter_map(|t| t.freed_at)
                    .max()
                    .map(|freed_at| freed_at + retention);
            }

            self.textures.extend(retained_targets);
            self.textures.extend(allocated_targets);
        }
    }

    pub fn entry_exists(&self, handle: &PictureCacheTextureHandle) -> bool {
        self.cache_entries.get_opt(handle).is_some()
    }

    pub fn set_debug_flags(&mut self, flags: DebugFlags) {
        self.debug_flags = flags;
    }

    #[cfg(feature = "replay")]
    pub fn filter(&self) -> TextureFilter {
        self.filter
    }

    #[cfg(feature = "replay")]
    pub fn retention(&self) -> Duration {
        self.retention
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use api::{DocumentId, IdNamespace};
    use crate::internal_types::TextureCacheAllocationKind;

    const RETENTION: Duration = Duration::from_secs(5);

    struct TestPool {
        textures: PictureTextures,
        stamp: FrameStamp,
        next_texture_id: CacheTextureId,
        tiles: Vec<PictureCacheTextureHandle>,
    }

    impl TestPool {
        fn new(retention: Duration) -> Self {
            TestPool {
                textures: PictureTextures::new(
                    DeviceIntSize::new(512, 512),
                    TextureFilter::Nearest,
                    retention,
                ),
                stamp: FrameStamp::first(DocumentId::new(IdNamespace(1), 1)),
                next_texture_id: CacheTextureId(1),
                tiles: Vec::new(),
            }
        }

        /// Build a frame and return how many textures it allocated and freed.
        fn frame(&mut self, now: Instant, new_tiles: Option<(usize, i32)>) -> (usize, usize) {
            let mut updates = TextureUpdateList::new();
            self.stamp.advance();
            self.textures.begin_frame(self.stamp, &mut updates);
            match new_tiles {
                Some((count, size)) => {
                    self.tiles = (0 .. count).map(|_| {
                        self.textures.get_or_allocate_tile(
                            DeviceIntSize::new(size, size),
                            &mut self.next_texture_id,
                            &mut updates,
                        )
                    }).collect();
                }
                None => {
                    for tile in &self.tiles {
                        self.textures.request(tile);
                    }
                }
            }
            self.textures.gc(now, &mut updates);
            count_updates(&updates)
        }

        fn gc(&mut self, now: Instant) -> (usize, usize) {
            let mut updates = TextureUpdateList::new();
            self.textures.gc(now, &mut updates);
            count_updates(&updates)
        }
    }

    fn count_updates(updates: &TextureUpdateList) -> (usize, usize) {
        let frees = updates.allocations
            .iter()
            .filter(|a| matches!(a.kind, TextureCacheAllocationKind::Free))
            .count();
        (updates.allocations.len() - frees, frees)
    }

    #[test]
    fn reuse_recently_freed_textures() {
        let start = Instant::now();
        let mut pool = TestPool::new(RETENTION);

        assert_eq!(pool.frame(start, Some((8, 512))), (8, 0));
        assert_eq!(pool.frame(start, Some((8, 512))), (8, 0));
        assert_eq!(pool.textures.next_gc(), None);

        assert_eq!(pool.frame(start, None), (0, 0));
        assert_eq!(pool.textures.next_gc(), Some(start + RETENTION));

        // None of these need a new texture, and no texture is waiting to be
        // freed while all of them are in use.
        let later = start + RETENTION / 2;
        assert_eq!(pool.frame(later, Some((8, 512))), (0, 0));
        assert_eq!(pool.textures.next_gc(), None);

        // The time starts again when the tiles are freed again.
        assert_eq!(pool.frame(later, None), (0, 0));
        assert_eq!(pool.textures.next_gc(), Some(later + RETENTION));
        assert_eq!(pool.gc(start + RETENTION), (0, 0));
        assert_eq!(pool.gc(later + RETENTION), (0, 6));
        assert_eq!(pool.textures.next_gc(), None);
        assert_eq!(pool.textures.textures.len(), 10);
    }

    #[test]
    fn retain_no_more_than_the_allocated_area() {
        let start = Instant::now();
        let mut pool = TestPool::new(RETENTION);

        pool.frame(start, Some((8, 512)));
        pool.frame(start, Some((3, 512)));
        assert_eq!(pool.frame(start, None), (0, 5));
        assert_eq!(pool.gc(start + RETENTION), (0, 2));

        // Large textures count for more than small ones.
        let mut pool = TestPool::new(RETENTION);
        pool.frame(start, Some((8, 1024)));
        pool.frame(start, Some((8, 512)));
        assert_eq!(pool.frame(start, None), (0, 6));
        assert_eq!(pool.textures.next_gc(), None);

        // Nothing is kept for a window without tiles.
        let mut pool = TestPool::new(RETENTION);
        pool.frame(start, Some((8, 512)));
        pool.frame(start, Some((0, 512)));
        assert_eq!(pool.frame(start, None), (0, 8));
        assert_eq!(pool.textures.next_gc(), None);
    }

    #[test]
    fn no_retention() {
        let start = Instant::now();
        let mut pool = TestPool::new(Duration::ZERO);

        pool.frame(start, Some((8, 512)));
        pool.frame(start, Some((8, 512)));
        assert_eq!(pool.frame(start, None), (0, 6));
        assert_eq!(pool.textures.next_gc(), None);
    }

    #[test]
    fn free_unused_textures() {
        let start = Instant::now();
        let mut pool = TestPool::new(RETENTION);

        pool.frame(start, Some((8, 512)));
        pool.frame(start, Some((8, 512)));
        pool.frame(start, None);

        let mut updates = TextureUpdateList::new();
        pool.textures.free_unused_textures(&mut updates);
        assert_eq!(count_updates(&updates), (0, 8));
        assert_eq!(pool.textures.next_gc(), None);

        // The tiles that are in use are still there.
        assert_eq!(pool.frame(start, None), (0, 0));
        assert!(pool.tiles.iter().all(|tile| pool.textures.entry_exists(tile)));
    }
}
