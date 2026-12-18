import React from 'react';
import { ArrowRight, Bike, ClipboardList, Headphones, HeartHandshake, ListChecks, MessageCircle, MessageSquare, Star, Store, Users } from 'lucide-react';
import { TEAMS, type TeamId } from '../utils/teams';

const teamIcons = {
  chatting: MessageCircle,
  'back-office': ClipboardList,
  rider: Bike,
  restaurant: Store,
  retention: HeartHandshake,
  ratings: Star,
  survey: ListChecks,
};

export function TeamPicker({ onSelect }: { onSelect: (id: TeamId) => void }) {
  return <main className="team-picker">
    <div className="team-picker-heading"><span className="team-eyebrow"><Users size={16} /> Knowledge Base</span>
      <h1>Choose your team</h1><p>Open your team's cases, guidance and tools.</p></div>
    {(['Voice', 'Non-Voice'] as const).map(group => <section key={group} className="team-group">
      <h2>{group === 'Voice' ? <Headphones size={18} /> : <MessageSquare size={18} />} {group}</h2>
      <div className="team-grid">{TEAMS.filter(t => t.group === group).map(t => {
        const Icon = teamIcons[t.id];
        return <button key={t.id} className="team-card" onClick={() => onSelect(t.id)}>
          <span className="team-icon" aria-hidden="true"><Icon size={30} strokeWidth={1.7} /></span>
          <span>{t.name}</span><ArrowRight className="team-arrow" size={17} aria-hidden="true" />
        </button>;
      })}</div>
    </section>)}
  </main>;
}
