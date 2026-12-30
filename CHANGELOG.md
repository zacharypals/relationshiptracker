# Changelog

Versions use MAJOR.MINOR.PATCH. The app version lives in `package.json` (shown in the People header and under More → Account). The server version lives in `worker/src/index.js` (`WORKER_VERSION`).
- PATCH: fixes, wording, colors. No new features.
- MINOR: a new feature, backward compatible.
- MAJOR: a change that needs data migration or breaks older devices.
Bump the version in every commit that changes behavior, then add a line here.

## App 0.9.0 (server 0.6.0)
- **Assistants can add photos without you uploading them.** A proposal can carry `fields.photo = {url}` (the server downloads the image) or, from ChatGPT, a photo you attached in the chat (new tool `add_photo_file`). Everything still waits for your approval.
- Import review: choose the square that is kept (tap the face, slide to zoom), and see which site a downloaded photo came from.
- Server: downloads are https only, public host names only, up to 5 MB, JPEG/PNG/WebP checked by content. Photos over 60 KB wait in private storage (`/api/inbox-photos/<id>`, signed-in only) and are deleted after 30 days.
- The connector's format text now tells assistants to send photos themselves. No new migrations; run `npx wrangler deploy` from worker/.

## Server 0.5.0 (app unchanged, 0.8.2)

- Assistants can upload a photo FILE instead of typing image data: new connector tool `start_photo_upload` returns a 15-minute signed address; PUT the file there, get a `ref`, and send `fields.photo = {ref, caption}` in `propose_changes`. The server checks that the file is a complete JPEG/PNG (60 KB max), parks it for 24 hours (20 per person, cleaned nightly), and puts the exact bytes into the proposal. Hand-typed base64 (`data`) still works but is no longer recommended.

## App 0.8.2

- Import review: a Skip button on each person (with Include again), a Discard this proposal button, and the Save button now reads "Save 2 of 3". When nothing is ticked on an assistant proposal it becomes Discard.

## App 0.8.1

- The More tab now shows a red count badge on its icon when proposals are waiting for approval (was a small dot after the label).

## App 0.8.0 (server 0.4.0)
- **Assistants can attach a photo to a person.** A Claude connector proposal can now carry one small photo per person (`fields.photo` = `{data, caption}`, base64 JPEG or PNG). It is only a proposal: nothing is saved until you approve it on the Import screen, where the photo shows on the person's card with an "Add this photo" tick-box.
- For a new person the photo becomes their main photo (so face cards for them start working). For someone who already has a photo, the new one is added only if you tick "Make this the main photo"; the old photo stays in their photos.
- When you approve, the app shrinks the photo and stores it like any photo you add yourself (private, uploaded in the background). **Undo import** also removes photos that came in with it.
- Limits (server): at most 4 photos per proposal, each up to about 60 KB (80,000 base64 characters); anything else is refused and the assistant is told why. Photo bytes do not count toward the 200,000-character text limit. Proposals without photos are exactly as before.
- The connector's format text no longer says "No photos". The ChatGPT paste instructions are unchanged (still no photos).
- Server: validates photos in `propose_changes` (size, base64, JPEG/PNG, count) and stores them only inside the pending proposal. No new migrations.

## App 0.7.2 (server 0.3.0)
- People and group grids: photos now line up across each row (tiles are top-aligned; long names and headlines are cut at two lines instead of stretching the tile). 3 columns on phones, 4 on wider screens. No functional changes.

## App 0.7.1 (server 0.3.0)
- Appearance controls moved to the header of the main screens (People, Study, Map, Groups, More): a sun/moon/half-circle button cycles Light → Dark → Auto, and a palette button next to it opens the color-style picker (Espresso light, Warm paper, Terracotta). The Appearance card in More is gone. Nothing else changed.

## App 0.7.0 (server 0.3.0)
- New look, no functional changes. Three light styles — **Espresso light** (default), **Warm paper**, **Terracotta** — plus one dark look. Choose Light / Dark / Auto and the style (see 0.7.1 for where the controls are). Saved per device and applied before the page paints.
- Rounder cards, pill buttons, chips and selects, terracotta tints, serif titles (Playfair Display) with DM Sans text (needs a connection the first time; falls back to system fonts offline).
- Higher contrast: darker muted text, stronger borders, dark header and tab bar in Espresso light.
- Outline icons in the tab bar; the Review tab is now called **Study**. Dividers between list rows removed.

## App 0.6.0 (server 0.3.0)
- New **Before you see them** section on each profile. The app builds it from what is saved: last contact and its note, what they are working on, conversations worth remembering, open reconnect ideas, how you met, memory cues. Private items stay blurred until tapped.
- New study card type **Before you see them**: the photo on the front, the same summary on the back. It appears only for people who have something to recall (a logged interaction, something they are working on, a conversation, or an open reconnect idea).
- **Study** button on every profile: a session with just that person's cards (all of them, not only the due ones).
- **Choose people…** on the study setup screen: search and tick specific people. It combines with the other sets.

## App 0.5.1 (server 0.3.0)
- Study: a set with no cards now says why (nothing due, or no photos).
- Study: new "Card style" switch. The default is "All question types" (who is this, what do they do, how did you meet, name to photo), as before. "One per person" is optional and shows one photo card whose back has everything.

## App 0.5.0 (server 0.3.0)
- Home address is now a multi-line box (street on one row, city and state on the next). The lookup joins the rows with commas.
- Study tab rebuilt. It opens on a setup screen: pick who (Everyone, Recently added, Longest since contact, any group; pick several), pick Due and new or All cards, and pick how many. The start button shows the exact card count. Your last choices are remembered on this device.
- The card is one centered card that flips (3D). Rating buttons stay off until you flip. Back and Skip move between cards; re-rating a card never counts twice. A summary shows Easy / Struggled / Forgot and offers Study again.
- A study session survives switching tabs. End or finish it to discard it.

## App 0.4.0 (server 0.3.0)
- New **Map** tab. Each person can have a home address. The app turns it into a point on a map (US Census geocoder, called from the Worker).
- Filters: everyone, stay connected, not in touch for 60+ days, or one group.
- "Near here": measure from your phone's location, a person, or a typed address. Distances are straight-line miles.
- Imports and assistants can now propose an address. It is never in search text or the assistant's roster.
- Map tiles come from OpenStreetMap. To use CARTO styles later, put the free CARTO key in `APP_CONFIG.MAP.CARTO_KEY` in `src/platform.js`.
- Server 0.3.0 adds `/api/geocode`. Deploy the Worker for the map to find addresses. No new migration.

## App 0.3.0 (server 0.2.0)
- Richer burnt-orange color scheme (light and dark).
- Version number shown in the People header; one source of truth (`package.json`).

## App 0.2.0 / server 0.2.0
- Assistant access: keys, connector, proposals approved on the Import screen.
- Edit people on the import review screen before saving.

## App 0.1.0 / server 0.1.0
- First version: people, photos, interaction log, flashcard review, groups, ChatGPT import, sync, nightly Drive backup.
