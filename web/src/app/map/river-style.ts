export const DANUBE_WIDTH_FACTOR = 2;

/** Match whole reach names, including bilingual border reaches, without widening side channels. */
export function riverWidthFactor(name?: string | null): number {
  for (const part of (name ?? '').split(/\s*\/\s*|\s+-\s+/)) {
    switch (part.trim().toLowerCase()) {
      case 'donau':
      case 'danube':
      case 'dunaj':
        return DANUBE_WIDTH_FACTOR;
      case 'inn':
      case 'en':
      case 'mur':
      case 'mura':
      case 'drau':
      case 'drava':
      case 'enns':
      case 'salzach':
        return 1.35;
    }
  }
  return 1;
}
