/**
 * Outbound fetch used for model-provider requests (SPEC §18.1 "URL safety").
 *
 * The provider base URL is validated when the config is saved, but a public-looking host name can later resolve to a
 * private or metadata address. This wrapper re-resolves the host before EVERY request and refuses private, loopback,
 * link-local and reserved answers, and never follows redirects (so a 3xx cannot bounce a request, with its API key, to
 * an internal host). Hosts the administrator allow-listed (ALLOW_LOCAL_PROVIDER_HOSTS, exact host:port) skip the
 * address check, which is the documented path for Ollama and other local servers.
 *
 * Known gap (docs/KNOWN_ISSUES.md): the check and the connection resolve DNS separately, so a rebinding attacker with
 * a very short TTL can still win the race. Closing it needs a connection-level pinned lookup (undici dispatcher).
 */
import { ProviderError } from '@resume-studio/ai';
import {
  isAllowedLocalProviderEndpoint,
  type Resolver,
  resolveAndCheck,
  UnsafeUrlError,
} from '@resume-studio/security';

export interface GuardedFetchOptions {
  allowLocalHosts: () => string | undefined;
  /** Test seams. */
  resolver?: Resolver;
  fetch?: typeof fetch;
}

export function createGuardedProviderFetch(opts: GuardedFetchOptions): typeof fetch {
  return async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      throw new ProviderError('unsafe_endpoint', 'The provider URL is not valid.');
    }
    if (!isAllowedLocalProviderEndpoint(url, opts.allowLocalHosts())) {
      if (url.protocol !== 'https:') {
        throw new ProviderError('unsafe_endpoint', 'Remote provider endpoints must use https.');
      }
      try {
        await resolveAndCheck(url.hostname, { resolver: opts.resolver });
      } catch (e) {
        if (e instanceof UnsafeUrlError) {
          throw new ProviderError(
            'unsafe_endpoint',
            `The provider host is not allowed: ${e.message} Local hosts must be added to ALLOW_LOCAL_PROVIDER_HOSTS by the administrator.`,
          );
        }
        throw e;
      }
    }
    return (opts.fetch ?? fetch)(input, { ...init, redirect: 'error' });
  };
}
