/** Absolute URL builders — never use relative links (they break inside index routes). */
const q = (params: Record<string, string | number | undefined | null>) => {
  const s = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => v !== undefined && v !== null && v !== '' && v !== 0 && s.set(k, String(v)));
  const str = s.toString();
  return str ? `?${str}` : '';
};

export const paths = {
  today: () => '/',
  library: () => '/library',
  newDeck: () => '/new',
  cutter: () => '/cutter',
  settings: () => '/settings',
  deck: (id: number) => `/deck/${id}`,
  practice: (id: number, o: { file?: number; concept?: number; mode?: string } = {}) => `/deck/${id}/practice${q(o)}`,
  cards: (id: number, o: { new?: number } = {}) => `/deck/${id}/cards${q({ new: o.new === undefined ? undefined : String(o.new) })}`,
  tests: (id: number) => `/deck/${id}/tests`,
  test: (id: number, testId: number) => `/deck/${id}/tests/${testId}`,
  guide: (id: number) => `/deck/${id}/guide`,
  insights: (id: number) => `/deck/${id}/insights`,
  sources: (id: number) => `/deck/${id}/sources`,
  savant: (id: number) => `/deck/${id}/savant`,
  savantCourse: (id: number, courseId: number) => `/deck/${id}/savant/${courseId}`,
  walkHub: (id: number) => `/deck/${id}/walk`,
  walk: (id: number, materialId: number) => `/deck/${id}/walk/${materialId}`,
  file: (id: number, fileId: number, o: { page?: number | null; cut?: boolean; fresh?: boolean } = {}) =>
    `/deck/${id}/sources/${fileId}${q({ page: o.page ?? undefined, cut: o.cut ? 1 : undefined, fresh: o.fresh ? 1 : undefined })}`,
};
