# Changelog

All notable changes to MK-Scene-Gallery are documented here.

## 0.17.1

- Stop repeated pan requests from refreshing lighting and vision on a
  stationary MK-Observer camera at a Scene boundary. This addresses a source
  of pulsing and dimming for observers on Foundry v14.
- Respect MK-Observer's camera limits when it supplies them and announce the
  start and end of local Scene transitions so it can suspend camera tracking.

## 0.17.0

- Export a Scene Map as one JSON file with its artwork, linked and assigned
  Scenes, attached Actors, and Actors used by Scene tokens. The export also
  includes journals and playlists referenced by the Scenes.
- Import the file into another world to recreate those documents and reconnect
  routes, tokens, and Scene assignments. Existing documents stay untouched.
  Worlds importing Actors must use the same game system as the source world.
- Continue importing older map-only files that reference existing documents
  and media.
- Show the destination's custom place name when hovering over a Scene route
  arrow.
- Keep the Scene view setting inside the Basics panel when editing a Scene,
  so the tab bar stays at its normal height.

## 0.16.0

- Change a Scene Map place's artwork from a gallery picker or by dropping one
  image onto the place, preserving routes, characters, layout, and saved state.
- Edit place names and image captions independently for each map, with empty
  fields falling back to the original text.
- Group Scene Map controls, show Scene assignments above the map, and use the
  place image for travel with a separate indicator for the group's location.
- Preserve native Scene artwork across image visits and return trips, and
  check destination images and attached Actors before leaving the current place.

- Restrict route buttons to GMs. Show arrow-only markers with destination names
  on hover; player-visible routes remain passive markers for players.
- Preload directly connected Scenes, image places, and saved character images
  on every client after arrival, with a bounded queue and recent-request reuse.

- Wait for the intended image and Scene dimensions to be drawn on every client,
  including routes between images in the same Scene. Share the initiating GM's
  animation duration with players while preserving local effect opt-outs.

- Keep the current image visible while removing only its decorative blur for
  route travel. Move both images against black, then fade in the destination's
  blur after movement finishes. Preserve native images, tokens, lighting, and
  player fog, and refresh backdrops before taking snapshots.

- Wait for each player's canvas and native transition to finish before revealing
  a destination. Composite fades and route slides in the browser, prepare
  filtered textures before animation, and recover smoothly from loading stalls.

- Fade the incoming Scene in as it slides into place during connected travel.

- Add an optional background fade around Scene and background-image transitions.
  Retain the previous fade-to-black option's saved choice.
- Highlight selected and focused link lines directly, without a rectangular
  browser focus outline around diagonal routes.
- Edit player visibility from a dropdown on each Scene Map link line. Show
  visible routes as solid lines and hidden routes as dashed lines. New links
  start hidden until enabled individually.
- Keep pan and zoom within the full padded Scene bounds for GMs and players,
  with a module default and a per-Scene override in Scene configuration.
- Automatically fit all places when opening, restoring, or switching Scene Maps,
  including layouts that need to zoom out below the usual manual zoom limit.
- Give each Scene a persistent blurred image behind its native background,
  fading to black at the viewport edges while remaining below tokens, lighting,
  and fog. Route slides restore the destination blur after movement finishes.

- Assign one Scene Map to each Foundry Scene and show connected places as edge
  markers on the active Scene. GMs choose per-link player visibility and can use
  hidden routes themselves.
- Recheck the current place and connection before GM marker travel applies
  saved Scene state and tokens.
- Place and rotate route markers at the actual angle between linked places,
  including diagonal routes. Slide Scenes along that same angle, moving the
  outgoing Scene away while its destination enters from the linked direction.

## 0.15.1

- Window gallery thumbnails to the viewport with buffered rows and reusable
  media cards; scroll batches update the grid without rebuilding the sidebar.
- Keep the latest pending image selection per Scene, including its preset and
  linked actions, and coalesce image-only background updates without discarding
  document edits which also change other fields.
- Cancel indexing when a gallery closes or its folder changes, bound cached
  indexes, and prevent cancelled or invalidated scans from restoring stale data.
- Release gallery caches, preview references, video resources, and render event
  listeners when windows close or their content is replaced.
- Bound background animation and resource waits so stalled frames cannot retain
  overlays indefinitely; clean overlays on canvas teardown and skip hidden-tab effects.
- Reuse normalized Scene Map data, debounce hook-driven redraws, and update only
  a dragged node's connected links instead of rebuilding map data on every move.

## 0.15.0

- Incorporated built-in Battle Transitions effects with a world-wide gallery
  selector, per-client duration, player synchronization, and upstream MIT credit.
- Added snapshot transitions for linked Foundry Scene travel in Scene Maps and
  the macro API `api.activateScene(sceneId)`, without external dependencies.
- Added Save/Update buttons to Scene Map places to capture and restore the native
  background and placement, dimensions, exact grid size, view, and actor tokens
  with their positions and state. Snapshots are stored separately for each place.
- Added the battle grid-size slider to the floating toolbar, made its buttons
  icon-only, and removed its Scene Map selector dropdown.
- Move the floating toolbar by dragging its panel or edges, with a hand cursor
  as the movement indicator and no dedicated drag button or border highlight.

## 0.14.0

- Added an always-on-top GM toolbar with a Scene Map selector, Open and Gallery
  buttons, and an MK Actors button when that module is enabled.
- The toolbar can be moved with its drag handle or arrow keys and remembers
  its position on each client.
- Attach Actors or canvas tokens to Scene Map places and load their tokens with
  the place. Manage attachments in a Characters panel, preserve token state
  between visits, and avoid duplicate tokens on repeat visits.
- Scene Map image nodes now update the selected/viewed Scene instead of the
  active Scene. Foundry Scene nodes continue to activate their linked Scene.

## 0.13.0

- Added multiple Scene Maps with draggable image and Foundry Scene nodes,
  connections, group-location markers, and pan, zoom, and fit controls.
- Added individual and batch gallery actions, drag-and-drop support, and a
  macro API for opening Scene Maps.
- Clicking a node or its Group here button activates its linked Foundry Scene
  or applies its image and saved preset to the active Scene, then moves the group
  marker after success.
- Scene Map images retain their saved presets and linked content when the
  gallery switches to a different folder.

## 0.12.2

- Apply virtual-folder exclusions to All Media's source subfolders and their
  counts, while keeping media accessible through virtual folders and saved filters.

## 0.12.1

- Use the namespaced FilePicker and UUID APIs supported by Foundry v13-v14.
- Refresh Scene background controls when v14 Levels are created, updated, or
  deleted.
- Capture and apply preset background colors on the viewed v14 Level instead of
  the legacy Scene field.
- Added an option when creating or editing a virtual folder to exclude its media
  from All Media while keeping it accessible in other gallery views.

## 0.12.0

- Added persistent virtual folders with creation, renaming, deletion, individual
  and batch moves, and drag-and-drop grouping without moving media files.
- Added selection controls and automatic virtual-folder grouping for uploads.

## 0.11.4

- Normalized Forge CDN paths back to data-source-relative folders so the
  gallery tree mirrors the configured Foundry directory structure.

## 0.11.3

- Preserved fully-qualified Forge and CDN media URLs so gallery thumbnails and
  previews do not rewrite them as invalid local Foundry routes.

## 0.11.2

- Fixed image and video previews on Foundry VTT v14 by normalizing media URLs
  to root-relative server routes.
- Synchronized ApplicationV2 preview rendering with v14 application lifecycle
  updates.

## 0.11.1

- Added explicit WebP upload support; WebP files can be previewed and assigned
  as Scene backgrounds like other gallery images.

## 0.11.0

- Redesigned Scene Details with compact navigation, Foundry-style settings, and
  a streamlined Basics section.
- Expanded image presets for grid, lighting, vision, initial view, Journal, and
  audio settings, including section-level copying from the active Scene.
- Improved gallery navigation with a collapsible folder sidebar and remembered
  window, folder, and display preferences.
- Added incremental media loading and a 30-item recent gallery.
- Improved gallery responsiveness and rendering performance.

## 0.10.4

- Added MK Module Hub Metadata Standard v1 metadata and a runtime gallery-open
  integration.

## 0.10.3

- Prevented flicker while transitioning Scene backgrounds.
- Corrected the Ko-fi username.

- Added GitHub funding metadata.

## 0.10.2

- Added support for Foundry VTT v13 and v14.
- Added fade transitions when Scene backgrounds change.

## 0.10.0

- Added folder-based gallery browsing with optional subfolders.
- Added image uploads, indexing, refresh, and pagination.
- Added image titles, descriptions, custom tags, Favorites, and Recently Displayed views.
- Added per-image Scene presets, including grid appearance, scale, lighting, fog, weather, background color, view, linked Journals, and Playlist Sounds.
- Added native Scene background image and looping WebM video controls.
- Added Scene Details editing and the ability to copy supported settings from the active Scene.
- Added inverse Ambient Light scaling when Scene grid size changes.
- Added image-title font-size and maximum Scene grid-size settings.
- Replaced the former `share-media-gallery` package ID with `mk-scene-gallery` and added legacy setting migration.
