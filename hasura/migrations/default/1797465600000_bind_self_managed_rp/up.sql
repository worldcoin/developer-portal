ALTER TABLE public.rp_registration
  ADD COLUMN initial_manager_address text,
  ADD COLUMN initial_signer_address text,
  ADD CONSTRAINT rp_initial_addresses_paired CHECK (
    (initial_manager_address IS NULL) = (initial_signer_address IS NULL)
  );
