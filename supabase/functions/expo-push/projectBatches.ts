/** Expo accepts at most 100 messages for one project per request. Legacy
 * registrations have no known project and must travel individually. */
export function expoProjectBatches<T>(items: T[], projectOf: (item: T) => string | null): T[][] {
  const batches: T[][] = [];
  const current = new Map<string, T[]>();
  for (const item of items) {
    const project = projectOf(item);
    if (!project) { batches.push([item]); continue; }
    let group = current.get(project);
    if (!group || group.length === 100) {
      group = [];
      current.set(project, group);
      batches.push(group);
    }
    group.push(item);
  }
  return batches;
}

export function isExpoPushToken(token: unknown): token is string {
  return typeof token === 'string' && /^(?:Expo|Exponent)PushToken\[[^\s\[\]]+\]$/.test(token);
}
