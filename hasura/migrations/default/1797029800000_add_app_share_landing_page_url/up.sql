-- The destination belongs to the app and survives metadata review and publication.
ALTER TABLE public.app ADD COLUMN share_landing_page_url text
  CHECK (
    length(share_landing_page_url) <= 2048
    AND share_landing_page_url ~ '^https://world[.]org/[a-z0-9_-]+(/[a-z0-9_-]+)*/?$'
    AND share_landing_page_url !~ '/rp-details(/|$)'
  );

UPDATE public.app
SET share_landing_page_url = 'https://world.org/world-id-for-zoom/get-started'
WHERE id = 'app_ac590a134414dfcd2296a97f14bce1d6';

UPDATE public.app
SET share_landing_page_url = 'https://world.org/world-id-for-tinder'
WHERE id = 'app_5ad2be731addf581206b6b54d9d71cce';
