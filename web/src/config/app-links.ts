const paths = [{ '/': '/invitation' }, { '/': '/reset-password' }];
const relation = 'delegate_permission/common.handle_all_urls';

function invalid(key: string): never {
  throw new Error(
    'Configuração inválida de links do Lotero em ' + key + '. Consulte infra/docs/secrets.md.',
  );
}

export function associations(env: NodeJS.ProcessEnv) {
  const team = env.LOTO_APPLE_TEAM_ID;
  const bundles = env.LOTO_APPLE_BUNDLE_IDS;
  const android = env.LOTO_ANDROID_APPS;
  const apple = () => {
    if (!team && !bundles) return null;
    if (!team || !/^[A-Z0-9]{10}$/.test(team)) return invalid('LOTO_APPLE_TEAM_ID');
    const ids = bundles?.split(',').map((s) => s.trim());
    if (
      !ids ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => id.length > 255 || !/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(id))
    )
      return invalid('LOTO_APPLE_BUNDLE_IDS');
    return {
      applinks: { details: [{ appIDs: ids.map((id) => team + '.' + id), components: paths }] },
    };
  };
  const digitalAssets = () => {
    if (!android) return null;
    const packages = new Set<string>();
    return android.split(';').map((entry) => {
      const [name, ...fingerprints] = entry.split(',').map((value) => value.trim());
      if (
        !name ||
        packages.has(name) ||
        name.length > 255 ||
        !/^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(name) ||
        !fingerprints.length ||
        fingerprints.some((value) => !/^(?:[\da-f]{2}:){31}[\da-f]{2}$/i.test(value))
      )
        return invalid('LOTO_ANDROID_APPS');
      packages.add(name);
      return {
        relation: [relation],
        target: {
          namespace: 'android_app',
          package_name: name,
          sha256_cert_fingerprints: fingerprints.map((v) => v.toUpperCase()),
        },
        relation_extensions: {
          [relation]: { dynamic_app_link_components: [...paths, { '/': '*', exclude: true }] },
        },
      };
    });
  };
  return { apple: apple(), android: digitalAssets() };
}

export function associationResponse(platform: 'apple' | 'android') {
  const data = associations(process.env)[platform];
  return data ? Response.json(data) : new Response(null, { status: 404 });
}
