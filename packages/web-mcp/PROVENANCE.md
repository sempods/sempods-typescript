# Source provenance

The standalone adapter originated in the Fundstück experiment in
`haed/sempods-apps`, tracked in [Fundstück #305](https://github.com/haed/sempods-apps/issues/305).
The prototype files were uncommitted in a working tree based on
`de30790dce89a7ec8111ed681caa19a693222344` at extraction time.
The SHA-256 checksums below identify those local inputs. The base commit
alone does not contain them.

| File in `apps/fundstueck/web-mcp/` | SHA-256                                                            |
| ---------------------------------- | ------------------------------------------------------------------ |
| `index.ts`                         | `53f7f641fc525b474be457730a6c3f53c61b9e2331bc3012301b981da7de5226` |
| `transport.ts`                     | `25bb066d43fef1108ad06576bebfb4a9f8c87a4cde39c5e6e0789cc5f1381989` |
| `profile.ts`                       | `6d68e11d2fa7bc92b224c56b62fd3e8360518eefc17d84d9b153846505036dbb` |

The SDK adapts registration, routing and anonymous MCP reads from the first two
files. It separates input validation and view selection, combines compatible
catalogues and validates calls per Pod. The reading profile projection now
preserves multiple context bindings, versions and localised field meanings.
The host still owns SHACL compilation, page selection and navigation.
