import React from 'react';

interface LoadingScreenProps {
  title: string;
  detail: string;
  compact?: boolean;
}

export const LoadingScreen: React.FC<LoadingScreenProps> = ({ title, detail, compact = false }) => (
  <section className={`loading-screen${compact ? ' loading-screen-compact' : ''}`} role="status" aria-live="polite">
    <div className="loading-card">
      <div className="loading-emblem" aria-hidden="true">
        <div className="loading-logo-wrap">
          <svg className="loading-burger" viewBox="0 0 72 72" fill="none">
            <path d="M8 31c0-15.46 12.54-28 28-28s28 12.54 28 28H8Z" className="burger-bun" />
            <path d="M18 19c2-2 3-2 5 0m10-7c2-2 3-2 5 0m10 7c2-2 3-2 5 0" className="burger-seeds" />
            <path d="M7 35h58" className="burger-line burger-edge" />
            <path d="m9 39 10 4 10-4 12 4 10-4 12 4" className="burger-lettuce" />
            <path d="M10 46h52" className="burger-line burger-cheese" />
            <path d="M11 50h50c0 5-5 8-11 8H22c-6 0-11-3-11-8Z" className="burger-patty" />
            <path d="M8 63h56" className="burger-line burger-edge" />
          </svg>
        </div>
      </div>

      <div className="loading-copy">
        <span className="loading-kicker">Breadfast · Knowledge Base</span>
        <h2>{title}</h2>
        <p>{detail}</p>
      </div>

      <div className="loading-dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <span className="loading-sr-only">Please wait</span>
    </div>
  </section>
);
