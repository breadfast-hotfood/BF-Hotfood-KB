export const TEAMS = [
  { id: 'chatting', name: 'Chatting Team', group: 'Non-Voice' },
  { id: 'back-office', name: 'Back-Office Team', group: 'Non-Voice' },
  { id: 'rider', name: 'Rider Support', group: 'Voice' },
  { id: 'restaurant', name: 'Restaurant Support', group: 'Voice' },
  { id: 'retention', name: 'Retention Team', group: 'Voice' },
  { id: 'ratings', name: 'Ratings', group: 'Voice' },
  { id: 'survey', name: 'Survey Team', group: 'Voice' },
] as const;

export type TeamId = typeof TEAMS[number]['id'];
export const isTeamId = (id: unknown): id is TeamId => TEAMS.some(t => t.id === id);
// Keep the existing Chatting documents and URLs compatible.
export const teamPointer = (id: TeamId = 'chatting') => id === 'chatting' ? 'meta/kb' : `meta/kb-${id}`;
export const teamVersionPrefix = (id: TeamId) => id === 'chatting' ? 'v-' : `team-${id}-`;
export const versionBelongsToTeam = (version: string, id: TeamId) => version.startsWith(teamVersionPrefix(id));
