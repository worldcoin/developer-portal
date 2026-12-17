ALTER TABLE public.rp_registration
  DROP CONSTRAINT rp_initial_addresses_paired,
  DROP COLUMN initial_manager_address,
  DROP COLUMN initial_signer_address;
