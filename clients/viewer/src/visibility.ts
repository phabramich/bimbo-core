import type { CompactEntity, Coordination } from './api';
import { members } from './coordination';

export type NodeVisibilityState = 'visible' | 'hidden-self' | 'hidden-inherited';

export interface SavedVisibility {
  hiddenIds?: string[];
  hiddenTypes?: string[];
  isolatedIds?: string[] | null;
}

interface VisibilitySnapshot {
  hiddenIds: Set<string>;
  hiddenTypes: Set<string>;
  isolatedIds: Set<string> | null;
}

export interface VisibilitySummary {
  active: boolean;
  /** Number of geometric/leaf-or-explicitly-hidden entities currently hidden by user overrides. */
  hiddenEntityCount: number;
  hiddenDirectIds: string[];
  hiddenTypes: string[];
  isolatedIds: string[] | null;
}

const MAX_HISTORY = 24;

/**
 * Manages user-controlled object visibility (Hide, Show, Isolate, Hide category)
 * cleanly layered on top of discipline/view visibility filters.
 */
export class VisibilityManager {
  private hiddenIds = new Set<string>();
  private hiddenTypes = new Set<string>();
  private isolatedIds: Set<string> | null = null;
  private history: VisibilitySnapshot[] = [];

  private parentOf = new Map<string, string | null>();
  private childrenOf = new Map<string, string[]>();
  private typeOf = new Map<string, string>();
  private systemMembers = new Map<string, string[]>();
  private zoneMembers = new Map<string, string[]>();

  // Precomputed caches for O(1) per-entity visibility checks during viewport updates.
  private expandedHidden = new Set<string>();
  private expandedIsolated: Set<string> | null = null;
  private hiddenCount = 0;

  syncModel(entities: readonly CompactEntity[], report: Coordination): void {
    this.parentOf.clear();
    this.childrenOf.clear();
    this.typeOf.clear();
    this.systemMembers.clear();
    this.zoneMembers.clear();

    const presentIds = new Set<string>();
    for (const e of entities) {
      presentIds.add(e.id);
      this.parentOf.set(e.id, e.parent);
      this.typeOf.set(e.id, e.type);
    }
    for (const e of entities) {
      if (e.parent && presentIds.has(e.parent)) {
        const list = this.childrenOf.get(e.parent) ?? [];
        list.push(e.id);
        this.childrenOf.set(e.parent, list);
      }
    }
    for (const sys of report.systems) {
      this.systemMembers.set(sys.id, members(sys));
    }
    for (const room of report.rooms) {
      for (const z of room.zones) {
        const list = this.zoneMembers.get(z.id) ?? [];
        list.push(room.id);
        this.zoneMembers.set(z.id, list);
      }
    }

    // Prune stale IDs if entities were deleted in a revision update.
    for (const id of Array.from(this.hiddenIds)) {
      if (!presentIds.has(id)) this.hiddenIds.delete(id);
    }
    if (this.isolatedIds) {
      for (const id of Array.from(this.isolatedIds)) {
        if (!presentIds.has(id)) this.isolatedIds.delete(id);
      }
      if (this.isolatedIds.size === 0) this.isolatedIds = null;
    }

    this.rebuildCaches();
  }

  /** Expand one or more entity IDs to include their full ownership subtree plus system/zone members. */
  expandSubtree(rootIds: Iterable<string>): Set<string> {
    const out = new Set<string>();
    const stack: string[] = [];
    for (const id of rootIds) {
      if (!out.has(id)) {
        out.add(id);
        stack.push(id);
      }
    }
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const kids = this.childrenOf.get(cur);
      if (kids) {
        for (const k of kids) {
          if (!out.has(k)) {
            out.add(k);
            stack.push(k);
          }
        }
      }
      const sysMems = this.systemMembers.get(cur);
      if (sysMems) {
        for (const m of sysMems) {
          if (!out.has(m)) {
            out.add(m);
            stack.push(m);
          }
        }
      }
      const zoneRooms = this.zoneMembers.get(cur);
      if (zoneRooms) {
        for (const r of zoneRooms) {
          if (!out.has(r)) {
            out.add(r);
            stack.push(r);
          }
        }
      }
    }
    return out;
  }

  private pushHistory(): void {
    this.history.push({
      hiddenIds: new Set(this.hiddenIds),
      hiddenTypes: new Set(this.hiddenTypes),
      isolatedIds: this.isolatedIds ? new Set(this.isolatedIds) : null,
    });
    if (this.history.length > MAX_HISTORY) this.history.shift();
  }

  private rebuildCaches(): void {
    this.expandedHidden = this.hiddenIds.size > 0 ? this.expandSubtree(this.hiddenIds) : new Set();
    this.expandedIsolated = this.isolatedIds ? this.expandSubtree(this.isolatedIds) : null;

    let count = 0;
    for (const [id, type] of this.typeOf) {
      if (type === 'Site') continue;
      if (this.isHidden(id, type)) count += 1;
    }
    this.hiddenCount = count;
  }

  isActive(): boolean {
    return this.hiddenIds.size > 0 || this.hiddenTypes.size > 0 || this.isolatedIds !== null;
  }

  canUndo(): boolean {
    return this.history.length > 0;
  }

  isHidden(id: string, type?: string): boolean {
    if (this.expandedHidden.has(id)) return true;
    const resolvedType = type ?? this.typeOf.get(id);
    if (resolvedType && this.hiddenTypes.has(resolvedType)) return true;
    if (this.expandedIsolated !== null && !this.expandedIsolated.has(id)) return true;
    return false;
  }

  isTypeHidden(type: string): boolean {
    return this.hiddenTypes.has(type);
  }

  isIsolatedTarget(id: string): boolean {
    return (
      this.isolatedIds !== null &&
      this.isolatedIds.size === 1 &&
      this.isolatedIds.has(id) &&
      this.hiddenIds.size === 0 &&
      this.hiddenTypes.size === 0
    );
  }

  nodeState(id: string, type?: string): NodeVisibilityState {
    if (this.hiddenIds.has(id)) return 'hidden-self';
    if (this.isHidden(id, type)) return 'hidden-inherited';
    return 'visible';
  }

  hide(id: string): boolean {
    if (this.typeOf.get(id) === 'Site') return false;
    if (this.isHidden(id)) return false;
    this.pushHistory();
    if (this.isolatedIds && this.isolatedIds.has(id) && this.isolatedIds.size > 1) {
      this.isolatedIds.delete(id);
    } else {
      this.hiddenIds.add(id);
    }
    this.rebuildCaches();
    return true;
  }

  show(id: string): boolean {
    if (!this.isHidden(id)) return false;
    this.pushHistory();

    // Remove direct hidden mark on the target itself.
    this.hiddenIds.delete(id);

    // If an ancestor is hidden, split that ancestor's hidden state onto sibling branches
    // so only the clicked node (and its subtree) becomes visible.
    const chain: string[] = [];
    let cursor: string | null | undefined = id;
    while (cursor) {
      chain.push(cursor);
      cursor = this.parentOf.get(cursor);
    }
    for (let i = chain.length - 1; i >= 1; i--) {
      const anc = chain[i]!;
      const nextTowardTarget = chain[i - 1]!;
      if (this.hiddenIds.has(anc)) {
        this.hiddenIds.delete(anc);
        for (const sibling of this.childrenOf.get(anc) ?? []) {
          if (sibling !== nextTowardTarget) {
            this.hiddenIds.add(sibling);
          }
        }
      }
    }

    // If the target's category was hidden, unhide that category.
    const ty = this.typeOf.get(id);
    if (ty && this.hiddenTypes.has(ty)) {
      this.hiddenTypes.delete(ty);
    }

    // If isolated mode excluded this node, add it to the isolated set.
    if (this.isolatedIds !== null && this.expandedIsolated && !this.expandedIsolated.has(id)) {
      this.isolatedIds.add(id);
    }

    this.rebuildCaches();
    return true;
  }

  toggle(id: string): 'hidden' | 'shown' | 'unchanged' {
    if (this.isHidden(id)) {
      return this.show(id) ? 'shown' : 'unchanged';
    }
    return this.hide(id) ? 'hidden' : 'unchanged';
  }

  areAllHidden(ids: readonly string[]): boolean {
    if (ids.length === 0) return false;
    let checked = 0;
    for (const id of ids) {
      if (this.typeOf.get(id) === 'Site') continue;
      checked++;
      if (!this.isHidden(id)) return false;
    }
    return checked > 0;
  }

  hideMany(ids: readonly string[]): number {
    const toHide = ids.filter((id) => this.typeOf.get(id) !== 'Site' && !this.isHidden(id));
    if (toHide.length === 0) return 0;
    this.pushHistory();
    for (const id of toHide) {
      if (this.isolatedIds && this.isolatedIds.has(id) && this.isolatedIds.size > 1) {
        this.isolatedIds.delete(id);
      } else {
        this.hiddenIds.add(id);
      }
    }
    this.rebuildCaches();
    return toHide.length;
  }

  showMany(ids: readonly string[]): number {
    const toShow = ids.filter((id) => this.isHidden(id));
    if (toShow.length === 0) return 0;
    this.pushHistory();
    for (const id of toShow) {
      this.hiddenIds.delete(id);
      const chain: string[] = [];
      let cursor: string | null | undefined = id;
      while (cursor) {
        chain.push(cursor);
        cursor = this.parentOf.get(cursor);
      }
      for (let i = chain.length - 1; i >= 1; i--) {
        const anc = chain[i]!;
        const nextTowardTarget = chain[i - 1]!;
        if (this.hiddenIds.has(anc)) {
          this.hiddenIds.delete(anc);
          for (const sibling of this.childrenOf.get(anc) ?? []) {
            if (sibling !== nextTowardTarget) this.hiddenIds.add(sibling);
          }
        }
      }
      const ty = this.typeOf.get(id);
      if (ty && this.hiddenTypes.has(ty)) this.hiddenTypes.delete(ty);
      if (this.isolatedIds !== null && this.expandedIsolated && !this.expandedIsolated.has(id)) {
        this.isolatedIds.add(id);
      }
    }
    this.rebuildCaches();
    return toShow.length;
  }

  isolate(id: string): 'isolated' | 'cleared' {
    if (this.isIsolatedTarget(id)) {
      this.showAll();
      return 'cleared';
    }
    this.pushHistory();
    const subtree = this.expandSubtree([id]);
    this.isolatedIds = new Set([id]);
    for (const memberId of subtree) {
      this.hiddenIds.delete(memberId);
      const t = this.typeOf.get(memberId);
      if (t) this.hiddenTypes.delete(t);
    }
    this.rebuildCaches();
    return 'isolated';
  }

  hideType(type: string): boolean {
    if (type === 'Site' || this.hiddenTypes.has(type)) return false;
    this.pushHistory();
    this.hiddenTypes.add(type);
    this.rebuildCaches();
    return true;
  }

  showType(type: string): boolean {
    if (!this.hiddenTypes.has(type)) return false;
    this.pushHistory();
    this.hiddenTypes.delete(type);
    this.rebuildCaches();
    return true;
  }

  toggleType(type: string): boolean {
    return this.hiddenTypes.has(type) ? this.showType(type) : this.hideType(type);
  }

  showAll(): boolean {
    if (!this.isActive()) return false;
    this.pushHistory();
    this.hiddenIds.clear();
    this.hiddenTypes.clear();
    this.isolatedIds = null;
    this.rebuildCaches();
    return true;
  }

  undo(): boolean {
    const prev = this.history.pop();
    if (!prev) return false;
    this.hiddenIds = prev.hiddenIds;
    this.hiddenTypes = prev.hiddenTypes;
    this.isolatedIds = prev.isolatedIds;
    this.rebuildCaches();
    return true;
  }

  reset(): void {
    this.hiddenIds.clear();
    this.hiddenTypes.clear();
    this.isolatedIds = null;
    this.history = [];
    this.rebuildCaches();
  }

  serialize(): SavedVisibility | undefined {
    if (!this.isActive()) return undefined;
    return {
      hiddenIds: Array.from(this.hiddenIds),
      hiddenTypes: Array.from(this.hiddenTypes),
      isolatedIds: this.isolatedIds ? Array.from(this.isolatedIds) : null,
    };
  }

  restore(saved?: SavedVisibility): void {
    this.hiddenIds = new Set(saved?.hiddenIds ?? []);
    this.hiddenTypes = new Set(saved?.hiddenTypes ?? []);
    this.isolatedIds = saved?.isolatedIds?.length ? new Set(saved.isolatedIds) : null;
    this.history = [];
    this.rebuildCaches();
  }

  summary(): VisibilitySummary {
    return {
      active: this.isActive(),
      hiddenEntityCount: this.hiddenCount,
      hiddenDirectIds: Array.from(this.hiddenIds),
      hiddenTypes: Array.from(this.hiddenTypes),
      isolatedIds: this.isolatedIds ? Array.from(this.isolatedIds) : null,
    };
  }
}
