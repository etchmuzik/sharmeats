-- 268_avatars_bucket_limits.sql
--
-- The public 'avatars' bucket (mig 167) has no size cap and no type allow-list
-- (storage.buckets read in production 2026-12-06: file_size_limit null,
-- allowed_mime_types null). The driver and restaurant apps check both on the device
-- (apps/driver/src/avatar.ts, apps/restaurant/src/logo.ts: 5 MB; JPEG, PNG, WebP,
-- HEIC), but any signed-in session, including the anonymous guest sessions the
-- customer app creates, can call Storage directly and put any file of any size under
-- its own uid folder, served publicly from this project's domain.
--
-- This puts the apps' own rules on the server, as
-- 20260724120946_kyc_upload_hardening.sql did for 'kyc'. 'image/jpg' is included
-- because both apps accept and send it.

update storage.buckets
   set file_size_limit = 5242880,
       allowed_mime_types = array['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic']
 where id = 'avatars';
