import { isContextIri } from '../catalogue.js';
import { canonicalPodUrl } from '../pod-url.js';
import { OAuthError } from './errors.js';
import { record } from './record.js';

/** The authorization details type for named access (SPS-AUTH-074). */
export const CONTEXT_ACCESS =
  'https://schema.sempods.org/authorization/context-access';

/**
 * What a grant allows (SPS-GRANT-006, -007). Each stands on its own: writing
 * includes no reading, and administering neither. With `**` it also reaches
 * every Context below, including later ones.
 */
export type ContextPermission =
  'read' | 'read**' | 'write' | 'write**' | 'manage**';

/** Permissions on one Context, or on every Context of the Pod. */
export interface ContextAccess {
  /**
   * The Context's IRI as the Pod names it, or the Pod's context namespace
   * `{pod}/_system/contexts` for all its Contexts. Compared as it is, never
   * normalized.
   */
  readonly identifier: string;
  /**
   * At least one, none twice. The namespace takes only `read**` and
   * `manage**` (SPS-GRANT-005).
   */
  readonly actions: readonly ContextPermission[];
}

const NAMESPACE = '/_system/contexts';
const PERMISSIONS: Readonly<Record<ContextPermission, true>> = {
  read: true,
  'read**': true,
  write: true,
  'write**': true,
  'manage**': true,
};

/**
 * The characters of an IRI path, unescaped (RFC 3987 §2.2, `ipchar` and `/`).
 * `isContextIri` parses with `URL`, which escapes others such as `<` instead
 * of refusing them; a Pod refuses such an identifier.
 */
const IRI_PATH =
  /^(?:(?!\p{NChar})[\w\-.~!$&'()*+,;=:@/\u{A0}-\u{D7FF}\u{F900}-\u{FFEF}\u{10000}-\u{DFFFF}\u{E1000}-\u{EFFFF}])+$/u;

function isPermission(value: unknown): value is ContextPermission {
  return typeof value === 'string' && Object.hasOwn(PERMISSIONS, value);
}

/** A frozen copy of valid access on the Pod `podUrl`, otherwise `undefined`. */
function checked(
  identifier: unknown,
  actions: unknown,
  podUrl: string,
): ContextAccess | undefined {
  if (typeof identifier !== 'string' || !Array.isArray(actions))
    return undefined;
  const permissions: unknown[] = [...(actions as readonly unknown[])];
  const namespace = identifier === podUrl + NAMESPACE;
  if (
    !(
      namespace ||
      (isContextIri(identifier, podUrl) &&
        IRI_PATH.test(identifier.slice(podUrl.length)))
    ) ||
    permissions.length === 0 ||
    new Set(permissions).size !== permissions.length ||
    !permissions.every(isPermission) ||
    (namespace && !permissions.every((p) => p === 'read**' || p === 'manage**'))
  )
    return undefined;
  return Object.freeze({ identifier, actions: Object.freeze(permissions) });
}

/**
 * The access to ask a Pod for, one entry per identifier: the actions of
 * entries for the same one add up (SPS-AUTH-075). Returns a frozen copy.
 * Anything the Pod would refuse, an unknown field included, is a
 * `configuration` failure with the field `access`.
 */
export function accessList(
  value: unknown,
  podUrl: string,
): readonly ContextAccess[] {
  const merged = new Map<string, ContextAccess>();
  const entries: readonly unknown[] = Array.isArray(value) ? value : [];
  for (const entry of entries) {
    const access =
      record(entry) && Object.keys(entry).length === 2
        ? checked(entry.identifier, entry.actions, podUrl)
        : undefined;
    if (!access) throw new OAuthError('configuration', 'access');
    const { identifier, actions } = access;
    const before = merged.get(identifier)?.actions ?? [];
    merged.set(
      identifier,
      Object.freeze({
        identifier,
        actions: Object.freeze([...new Set([...before, ...actions])]),
      }),
    );
  }
  if (merged.size === 0) throw new OAuthError('configuration', 'access');
  return Object.freeze([...merged.values()]);
}

/** The value of `authorization_details` for checked access (RFC 9396 §2). */
export function authorizationDetails(access: readonly ContextAccess[]): string {
  return JSON.stringify(
    access.map(({ identifier, actions }) => ({
      type: CONTEXT_ACCESS,
      identifier,
      actions,
    })),
  );
}

/**
 * The grants a token answer reports (SPS-AUTH-083): one object of this type
 * per anchor, and an empty array for none. A report that breaks this shape
 * anywhere is `undefined`, never read in part. Objects of another type say
 * nothing about grants, so a list of only such objects is no report either.
 */
export function grantReport(
  value: unknown,
  podUrl: string,
): readonly ContextAccess[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const grants = new Map<string, ContextAccess>();
  for (const item of value as readonly unknown[]) {
    if (!record(item) || typeof item.type !== 'string') return undefined;
    if (item.type !== CONTEXT_ACCESS) continue;
    const grant =
      Object.keys(item).length === 3
        ? checked(item.identifier, item.actions, podUrl)
        : undefined;
    if (!grant || grants.has(grant.identifier)) return undefined;
    grants.set(grant.identifier, grant);
  }
  if (grants.size === 0 && value.length > 0) return undefined;
  return Object.freeze([...grants.values()]);
}

/**
 * Whether the reported grants cover all of `access`: for each action a grant
 * of the same right that reaches as far. For example, `read**` on `family`
 * covers `read` and `read**` on `family` and on `family/trip`, but no writing,
 * and not `family-archive`. Only `manage**` on the context namespace covers
 * administering the whole Pod; `manage**` on every Context it has today does
 * not (SPS-GRANT-007, SPS-AUTH-083).
 *
 * It compares the two lists and nothing else. A report describes the moment
 * the Pod sent it, and the Pod decides on every request. Without a report, for
 * an empty `access` and for a missing entry or one no Pod accepts, the answer
 * is `false`.
 */
export function grantsCover(
  reportedGrants: readonly ContextAccess[] | undefined,
  access: readonly ContextAccess[],
): boolean {
  const grants = (reportedGrants ?? []).flatMap((entry) => located(entry));
  return (
    access.length > 0 &&
    // `every` skips the holes of a sparse array; they are no covered access.
    Array.from(access).every((entry) => {
      const [wanted] = located(entry);
      return (
        wanted !== undefined &&
        wanted.actions.every((action) =>
          grants.some((grant) => reaches(grant, wanted, action)),
        )
      );
    })
  );
}

interface Located extends ContextAccess {
  readonly podUrl: string;
}

/**
 * Valid access with the Pod its identifier belongs to, otherwise none. A
 * context path has no `_system` segment (SPS-CTX-010), so the last namespace
 * in an identifier is its Pod's, also for a Pod whose own address looks like a
 * Context of another one.
 */
function located(entry: unknown): readonly Located[] {
  if (!record(entry) || typeof entry.identifier !== 'string') return [];
  const { identifier, actions } = entry;
  const podUrl = identifier.slice(0, identifier.lastIndexOf(NAMESPACE));
  try {
    canonicalPodUrl(podUrl, 'loopback-http');
  } catch {
    return [];
  }
  const access = checked(identifier, actions, podUrl);
  return access ? [{ ...access, podUrl }] : [];
}

function reaches(
  grant: Located,
  wanted: Located,
  action: ContextPermission,
): boolean {
  if (grant.podUrl !== wanted.podUrl) return false;
  const recursive = `${action.replace('**', '')}**`;
  const below = grant.actions.some((held) => held === recursive);
  return grant.identifier === wanted.identifier
    ? below || grant.actions.includes(action)
    : below && wanted.identifier.startsWith(`${grant.identifier}/`);
}
