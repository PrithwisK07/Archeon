import { useMemo } from 'react';
import {
  REFERENTIAL_ACTIONS,
  type Entity,
  type Field,
  type ReferentialAction,
  type Relation,
} from '@zero-dollar/ir-core';
import { useArchitectureStore } from '../../../store/architectureStore';
import { columnLinksOf, type ColumnLink } from '../../../lib/columnLinks';

export function FieldRelations({ entity, field }: { entity: Entity; field: Field }) {
  const { present, dispatch } = useArchitectureStore();

  const links = useMemo(
    () =>
      columnLinksOf(present).filter(
        (l) =>
          (l.child === entity.name && l.childColumn === field.name) ||
          (l.parent === entity.name && l.parentColumn === field.name)
      ),
    [present, entity.name, field.name]
  );

  const target = (link: ColumnLink) => ({
    sourceEntity: link.parent,
    targetEntity: link.child,
    sourceField: link.parentColumn,
    targetField: link.childColumn,
  });

  const update = (
    link: ColumnLink,
    payload: { type?: Relation['type']; onDelete?: ReferentialAction; onUpdate?: ReferentialAction }
  ) => dispatch({ action: 'UPDATE_RELATION', ...target(link), payload }, 'Relation updated.');

  if (links.length === 0) return null;

  return (
    <div className="pt-4 mt-5 border-t border-white/[0.08] space-y-3">
      <span className="block text-[11px] font-mono uppercase tracking-wider text-[#8a8b9a]">
        Relationships ({links.length})
      </span>

      {links.map((link) => (
        <div key={`${link.key.constraint}:${link.childColumn}`} className="p-3 rounded-lg bg-[#101219] border border-white/[0.09] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-mono text-[#3fc6d8] truncate">
              {link.parent}.{link.parentColumn} → {link.child}.{link.childColumn}
            </span>
            <button
              type="button"
              onClick={() => dispatch({ action: 'REMOVE_RELATION', ...target(link) }, 'Relation removed.')}
              className="text-[11px] font-mono text-[#565766] hover:text-[#e0708f] cursor-pointer flex-none"
              title="Remove relation"
            >
              Unlink
            </button>
          </div>

          {link.key.childColumns.length > 1 && (
            <p className="text-[10.5px] font-mono text-[#8a8b9a]">
              Part of a composite key: {link.key.childColumns.join(', ')}
            </p>
          )}

          <div className="grid grid-cols-2 gap-2 pt-0.5">
            <div>
              <label className="block text-[10px] font-mono text-[#8a8b9a] mb-1">Cardinality</label>
              <select
                value={link.key.type}
                onChange={(e) => update(link, { type: e.target.value as Relation['type'] })}
                className="w-full bg-[#14161d] border border-white/[0.09] focus:border-[#e08a3c]/50 rounded px-2 py-1.5 text-[11.5px] font-mono text-[#e8e8ee] outline-none cursor-pointer"
              >
                <option value="ONE_TO_ONE">1 : 1</option>
                <option value="ONE_TO_MANY">1 : N</option>
                <option value="MANY_TO_MANY">N : M</option>
              </select>
            </div>

            {(['onDelete', 'onUpdate'] as const).map((rule) => (
              <div key={rule}>
                <label className="block text-[10px] font-mono text-[#8a8b9a] mb-1">
                  {rule === 'onDelete' ? 'On Delete' : 'On Update'}
                </label>
                <select
                  value={link.key[rule]}
                  onChange={(e) => update(link, { [rule]: e.target.value as ReferentialAction })}
                  className="w-full bg-[#14161d] border border-white/[0.09] focus:border-[#e08a3c]/50 rounded px-2 py-1.5 text-[11.5px] font-mono text-[#e8e8ee] outline-none cursor-pointer"
                >
                  {REFERENTIAL_ACTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}