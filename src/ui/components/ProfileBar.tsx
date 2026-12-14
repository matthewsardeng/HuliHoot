import { useId, useState, type FormEvent } from 'react';
import type { HootActions, HootSnapshot } from '../../contracts';
import { getIconForProfile } from '../copy';
import { HootIcon } from '../icons/HootIcon';

interface ProfileBarProps {
  snapshot: HootSnapshot;
  actions: HootActions;
}

export function ProfileBar({ snapshot, actions }: ProfileBarProps) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const inputId = useId();
  const { profiles, activeProfileId } = snapshot;

  const saveProfile = (event: FormEvent) => {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    const id = `custom-${Date.now().toString(36)}`;
    actions.saveCustomProfile({
      id,
      name: clean,
      icon: 'spark',
      presetId: snapshot.presetId,
      enabledTriggers: { ...snapshot.enabledTriggers },
      delivery: { ...snapshot.delivery },
      deliveryOverrides: {
        categories: { ...snapshot.deliveryOverrides.categories },
        triggers: { ...snapshot.deliveryOverrides.triggers },
      },
    });
    actions.selectProfile(id);
    setName('');
    setAdding(false);
  };

  return (
    <section aria-label="Listening profiles" className="min-w-0">
      <div className="hoot-profile-rail hoot-profile-rail-single" role="group" aria-label="Switch listening profile">
        {profiles.map((profile) => {
          const active = profile.id === activeProfileId;
          return (
            <div key={profile.id} className="inline-flex flex-none items-center gap-1">
              <button
                type="button"
                className="hoot-chip"
                aria-pressed={active}
                onClick={() => actions.selectProfile(profile.id)}
              >
                <span className="hoot-profile-chip-icon inline-flex" aria-hidden="true">
                  <HootIcon
                    name={getIconForProfile(profile.icon)}
                    size={17}
                    jiggle
                    style={{ color: active ? 'currentColor' : 'var(--hoot-accent)' }}
                  />
                </span>
                <span>{profile.name}</span>
              </button>
              {!profile.builtIn ? (
                <button
                  type="button"
                  className="hoot-icon-btn"
                  aria-label={`Delete ${profile.name} profile`}
                  title={`Delete ${profile.name}`}
                  onClick={() => actions.deleteCustomProfile(profile.id)}
                >
                  <HootIcon name="trash" size={16} />
                </button>
              ) : null}
            </div>
          );
        })}
        <button
          type="button"
          className="hoot-chip"
          aria-expanded={adding}
          onClick={() => setAdding((v) => !v)}
        >
          <span className="hoot-profile-chip-icon inline-flex" aria-hidden="true">
            <HootIcon name="plus" size={16} jiggle style={{ color: 'var(--hoot-accent)' }} />
          </span>
          <span>Save</span>
        </button>
      </div>

      {adding ? (
        <form
          onSubmit={saveProfile}
          className="hoot-panel hoot-fade-in mt-2 flex flex-wrap items-center gap-2"
        >
          <label htmlFor={inputId} className="hoot-visually-hidden">
            New profile name
          </label>
          <input
            id={inputId}
            type="text"
            className="hoot-input flex-1"
            style={{ minWidth: 160 }}
            maxLength={28}
            placeholder="Profile name (e.g. Studio)"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoFocus
          />
          <button type="submit" className="hoot-btn hoot-btn-primary" disabled={!name.trim()}>
            Save profile
          </button>
          <button type="button" className="hoot-btn hoot-btn-quiet" onClick={() => setAdding(false)}>
            Cancel
          </button>
        </form>
      ) : null}
    </section>
  );
}
