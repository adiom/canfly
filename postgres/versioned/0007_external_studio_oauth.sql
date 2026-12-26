ALTER TABLE public.mcp_oauth_codes
  DROP CONSTRAINT mcp_oauth_codes_scope_check,
  ADD CONSTRAINT mcp_oauth_codes_scope_check CHECK (
    scope IN ('canfly:content', 'canfly:studio:read', 'canfly:studio:read canfly:studio:write')
  );

ALTER TABLE public.mcp_oauth_grants
  DROP CONSTRAINT mcp_oauth_grants_scope_check,
  ADD CONSTRAINT mcp_oauth_grants_scope_check CHECK (
    scope IN ('canfly:content', 'canfly:studio:read', 'canfly:studio:read canfly:studio:write')
  );

INSERT INTO public.mcp_oauth_clients (client_name, redirect_uris, client_id_url)
VALUES ('Внешний клиент Studio', ARRAY[]::text[], 'urn:canfly:external-studio');
