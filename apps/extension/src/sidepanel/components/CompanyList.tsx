import React from "react";
import { ChevronRight, MapPin } from "lucide-react";
import type { Company } from "../../lib/api.js";
import { initials, nice, fmtCnpj } from "./ui.js";

export function CompanyList({ companies, onPick }: { companies: Company[]; onPick: (c: Company) => void }) {
  return (
    <div>
      {companies.map((c) => {
        const name = nice(c.trade_name || c.legal_name);
        return (
          <div key={c.id} className="item" onClick={() => onPick(c)}>
            <div className="avatar">{initials(name)}</div>
            <div className="grow">
              <div className="ellipsis" style={{ fontWeight: 500 }}>{name}</div>
              <div className="muted small ellipsis">
                {c.trade_name && c.trade_name !== c.legal_name ? `${nice(c.legal_name)} · ` : ""}{fmtCnpj(c.cnpj)}
              </div>
              {(c.city || c.state) && (
                <div className="muted small"><MapPin size={10} style={{ verticalAlign: -1 }} /> {[nice(c.city), c.state].filter(Boolean).join(", ")}</div>
              )}
            </div>
            <ChevronRight size={14} className="muted" />
          </div>
        );
      })}
    </div>
  );
}
