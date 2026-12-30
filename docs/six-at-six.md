# Preview a Six at Six edition

Only use reviewed, public, all-audiences clips with permission to feature them.
An editor verifies credits, original dates, remake permissions and the backup
list before export. Never include user-specific suggestions or viewer data.

1. Place the approved JSON export in `six-preview/YYYY-MM-DD.json` at the
   project root. Keep it outside `public/` so it cannot be copied into a build.
2. Run `npx vite --host 127.0.0.1` on the review machine and open
   `/six/YYYY-MM-DD` on the printed local origin. The date is the viewer's
   local calendar date. The edition opens at 18:00 and closes at its UTC expiry.
3. Check the exact credits and clip order, skip forward and back, play through
   the last clip and try replay. Remove a clip or the file and confirm the
   preview updates on focus or within the next minute. The ordinary clip link
   opens the canonical video in the app or web. Copy edition link produces the
   intended public URL for inspection only. The edition route is absent from
   production builds. Do not distribute the link.

## Format

The following synthetic example validates the shape. Its invented event ID
cannot resolve to playable media.

```json
{
  "date": "2026-12-30",
  "expiresAt": "2027-01-01T12:00:00Z",
  "picks": [{
    "id": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "credit": "Example animator",
    "kind": "original"
  }],
  "backups": []
}
```

Provide one to six picks and zero to six original backups, with unique
lowercase 64-hex event IDs and credits of 1–120 characters. A Friday edition
uses originals only with one clip per creator. Other days may also include an
`anniversary` clip with an earlier `originalDate` on the same month and day, or
an adjacent `then` and `now` pair. A missing half removes the pair.

The preview checks exact events against the public video API, requires a
reviewed safe Divine media hash and filters the result against viewer blocks,
mutes and detected age gates. It only fills missing slots from approved
backups. Drop a withdrawn item from the export and publish the revised local
file, or remove the entire file. An unavailable edition has no playable list.
