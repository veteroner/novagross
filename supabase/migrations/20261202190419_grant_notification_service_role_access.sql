-- Keep the notification Data API calls working when table grants are explicit.
-- Push dispatch reads and updates devices and queued notifications.
-- Account deletion removes the corresponding records and notification preferences.
GRANT SELECT, UPDATE, DELETE ON TABLE public.notification_outbox, public.push_devices TO service_role;
GRANT SELECT, DELETE ON TABLE public.notification_preferences TO service_role;
