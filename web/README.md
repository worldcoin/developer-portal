# Web

This folder contains the frontend code and API code for World's Developer Portal.

## Self-managed World ID registration

An app team owner or admin supplies both `manager_address` and `signer_address` to
`register_rp` in `self_managed` mode. Both must be nonzero Ethereum addresses.
Use that pair for the initial registration on each registry. Wait for the
Portal to confirm registration before rotating either key on-chain.
An owner transferring a managed RP supplies the new manager and keeps the
existing signer.

The Portal checks production and staging independently. Until the first match
on each registry, a missing or mismatched pair cannot activate the RP, even if
the on-chain record is inactive and later becomes active. After confirmation,
the on-chain manager controls subsequent changes. The initial addresses are
historical approvals and may differ from the current keys.

### Rollout and recovery

Apply the database migration and Hasura metadata before deploying the web
service. Drain older status readers before resuming self-managed registrations
and transfers. Older readers can still accept an unapproved pair.

Review existing self-managed rows with missing initial addresses. For a
pending registration or transfer, independently confirm the RP ID and both
intended addresses with the team's owner or admin before recording the pair
together. Never populate approvals from registry data alone. If someone else
controls the ID, keep the registration blocked and escalate for a replacement
ID. Changing RP IDs changes user nullifiers.

Existing registered and deactivated records keep following on-chain updates.
Review their original authorization separately, especially for registrations
completed before rollout.
