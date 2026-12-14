import { useEffect, useState } from 'react';
import {
  LEGAL_META,
  OPEN_SOURCE_LICENSES,
  PRIVACY_DATA_MATRIX,
  PRIVACY_SECTIONS,
  SAFETY_CHECKLIST,
  TERMS_SECTIONS,
} from '../legalContent';
import { HootIcon } from '../icons/HootIcon';
import { Sheet } from './Sheet';

export type LegalTab = 'terms' | 'privacy' | 'safety';

export interface LegalSheetProps {
  open: boolean;
  onClose: () => void;
  initialTab?: LegalTab;
}

const TABS: readonly { id: LegalTab; label: string }[] = [
  { id: 'terms', label: 'Terms & Conditions' },
  { id: 'privacy', label: 'Data Privacy' },
  { id: 'safety', label: 'Safety & Licenses' },
];

export function LegalSheet({ open, onClose, initialTab = 'terms' }: LegalSheetProps) {
  const [tab, setTab] = useState<LegalTab>(initialTab);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
    }
  }, [open, initialTab]);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Legal and privacy"
      description={`Version ${LEGAL_META.version} · Effective ${LEGAL_META.effectiveDate}`}
    >
      <div className="hoot-segmented" role="tablist" aria-label="Legal sections">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            className="hoot-segmented-btn"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'terms' ? (
        <div role="tabpanel" className="flex flex-col gap-5">
          {TERMS_SECTIONS.map((sec) => (
            <section key={sec.id} className="flex flex-col gap-2">
              <h3 className="hoot-section-title">{sec.title}</h3>
              {sec.paragraphs.map((p, idx) => (
                <p key={idx} className="hoot-small m-0">
                  {p}
                </p>
              ))}
              {sec.bullets ? (
                <ul className="m-0 flex flex-col gap-1 ps-5 hoot-small">
                  {sec.bullets.map((b, idx) => (
                    <li key={idx}>{b}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ))}
        </div>
      ) : null}

      {tab === 'privacy' ? (
        <div role="tabpanel" className="flex flex-col gap-5">
          {PRIVACY_SECTIONS.map((sec) => (
            <section key={sec.id} className="flex flex-col gap-2">
              <h3 className="hoot-section-title">{sec.title}</h3>
              {sec.paragraphs.map((p, idx) => (
                <p key={idx} className="hoot-small m-0">
                  {p}
                </p>
              ))}
              {sec.bullets ? (
                <ul className="m-0 flex flex-col gap-1 ps-5 hoot-small">
                  {sec.bullets.map((b, idx) => (
                    <li key={idx}>{b}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ))}

          <section className="flex flex-col gap-2">
            <h3 className="hoot-section-title">Data handling summary</h3>
            <div className="hoot-table-wrap">
              <table className="hoot-table">
                <thead>
                  <tr>
                    <th>Mode</th>
                    <th>Where stored</th>
                    <th>What is stored</th>
                    <th>Raw audio</th>
                  </tr>
                </thead>
                <tbody>
                  {PRIVACY_DATA_MATRIX.map((row) => (
                    <tr key={row.id}>
                      <td className="font-semibold">{row.mode}</td>
                      <td>{row.whereStored}</td>
                      <td>{row.whatIsStored}</td>
                      <td>{row.rawAudio}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : null}

      {tab === 'safety' ? (
        <div role="tabpanel" className="flex flex-col gap-5">
          <section className="flex flex-col gap-2">
            <h3 className="hoot-section-title flex items-center gap-2">
              <HootIcon name="shield" size={18} style={{ color: 'var(--hoot-accent)' }} />
              Safety checklist
            </h3>
            <ul className="m-0 flex flex-col gap-2 ps-5 hoot-small">
              {SAFETY_CHECKLIST.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          </section>

          <section className="flex flex-col gap-2">
            <h3 className="hoot-section-title flex items-center gap-2">
              <HootIcon name="scale" size={18} style={{ color: 'var(--hoot-accent)' }} />
              Open-source licenses
            </h3>
            <ul className="m-0 list-none p-0 flex flex-col gap-2">
              {OPEN_SOURCE_LICENSES.map((lic) => (
                <li key={lic.id} className="hoot-callout flex flex-col gap-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold hoot-small">{lic.name}</span>
                    <span className="hoot-badge hoot-badge-muted">{lic.license}</span>
                  </div>
                  <p className="hoot-muted hoot-xs m-0">{lic.purpose}</p>
                  <p className="hoot-muted hoot-xs m-0">{lic.attribution}</p>
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : null}
    </Sheet>
  );
}
