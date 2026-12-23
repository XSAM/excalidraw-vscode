import { useEffect, useState } from "react";
import {
  DefaultSidebar,
  getCommonBounds,
  isElementLink,
  Sidebar,
} from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

type SceneElements = ReturnType<ExcalidrawImperativeAPI["getSceneElements"]>;
type SceneElement = SceneElements[number];
type TocItem = { id: string; title: string; level: number };

export const TOC_TAB = "toc";

type Group = { ids: string[]; x1: number; y1: number; x2: number; y2: number };

/** Rows from top to bottom, then left to right in each row. */
function inRowOrder(groups: Group[]): Group[] {
  const rows: Group[][] = [];
  for (const group of [...groups].sort((a, b) => a.y1 - b.y1)) {
    const first = rows[rows.length - 1]?.[0];
    const shorter = first && Math.min(first.y2 - first.y1, group.y2 - group.y1);
    if (first && group.y1 < first.y1 + shorter / 2) {
      rows[rows.length - 1].push(group);
    } else {
      rows.push([group]);
    }
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x1 - b.x1));
}

/** Gaps up to this many times the smallest one count as equally close. */
const GAP_TOLERANCE = 1.5;

/**
 * Reading order by proximity: the closest boxes are read together, so a tight
 * column is finished before moving on to a panel further to the right. Boxes
 * that are about equally far apart, as in a grid, are read row by row.
 */
export function inReadingOrder(
  boxes: { id: string; box: SceneElement }[]
): string[] {
  const groupOf: Group[] = boxes.map(({ id, box }) => ({
    ids: [id],
    x1: box.x,
    y1: box.y,
    x2: box.x + box.width,
    y2: box.y + box.height,
  }));
  const gaps = groupOf
    .flatMap((a, i) =>
      groupOf.slice(i + 1).map((b, j) => ({
        a: i,
        b: i + 1 + j,
        gap: Math.hypot(
          Math.max(0, a.x1 - b.x2, b.x1 - a.x2),
          Math.max(0, a.y1 - b.y2, b.y1 - a.y2)
        ),
      }))
    )
    .sort((a, b) => a.gap - b.gap);

  for (let i = 0; i < gaps.length; ) {
    const { a, b, gap } = gaps[i];
    if (groupOf[a] === groupOf[b]) {
      i++;
      continue;
    }
    // Join everything about this close in one go, so that it is ordered as a
    // whole rather than pair by pair
    const clusters = new Map<Group, Set<Group>>();
    const clusterOf = (group: Group) => clusters.get(group) ?? new Set([group]);
    for (; i < gaps.length && gaps[i].gap <= gap * GAP_TOLERANCE; i++) {
      const merged = new Set([
        ...clusterOf(groupOf[gaps[i].a]),
        ...clusterOf(groupOf[gaps[i].b]),
      ]);
      merged.forEach((group) => clusters.set(group, merged));
    }
    for (const cluster of new Set(clusters.values())) {
      const members = inRowOrder([...cluster]);
      const joined: Group = {
        ids: members.flatMap((group) => group.ids),
        x1: Math.min(...members.map((group) => group.x1)),
        y1: Math.min(...members.map((group) => group.y1)),
        x2: Math.max(...members.map((group) => group.x2)),
        y2: Math.max(...members.map((group) => group.y2)),
      };
      groupOf.forEach((group, index) => {
        if (cluster.has(group)) groupOf[index] = joined;
      });
    }
  }
  return groupOf[0]?.ids ?? [];
}

const HEADING = /^(#{1,6})\s+(.+)/;

function parseHeading(element: SceneElement) {
  const match =
    element.type === "text" ? HEADING.exec(element.originalText) : null;
  return match && { level: match[1].length, title: match[2].trim() };
}

/** Reading order, with headings inside another heading's section after it. */
function inOutlineOrder(all: SceneElements, entries: SceneElement[]) {
  const sections = entries.flatMap((owner) => {
    const section = findSection(all, owner.id);
    return section ? [{ owner, section }] : [];
  });
  const children = new Map<string | undefined, SceneElement[]>();
  for (const entry of entries) {
    // The closest parent has the smallest section. A section never holds a
    // heading of the same or a higher rank, so this cannot form a cycle.
    const [parent] = sections
      .filter(
        ({ owner, section }) =>
          owner.id !== entry.id &&
          parseHeading(entry) &&
          encloses(section, entry)
      )
      .sort((a, b) => area(a.section) - area(b.section));
    const key = parent?.owner.id;
    children.set(key, [...(children.get(key) ?? []), entry]);
  }
  // Compare whole sections, as the gaps between headings alone also depend on
  // how much is written below each of them
  const boxes = new Map(sections.map((s) => [s.owner.id, s.section]));
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const visit = (key?: string): SceneElement[] =>
    inReadingOrder(
      (children.get(key) ?? []).map((el) => ({
        id: el.id,
        box: boxes.get(el.id) ?? el,
      }))
    ).flatMap((id) => [byId.get(id)!, ...visit(id)]);
  return visit();
}

/** Frames are top-level entries; "# Heading" texts nest by number of #s. */
export function buildToc(elements: SceneElements): TocItem[] {
  const headings = new Map<string, TocItem>();
  for (const element of elements) {
    const heading = parseHeading(element);
    if (heading) {
      headings.set(element.id, {
        id: element.id,
        title: heading.title,
        level: heading.level - 1,
      });
    }
  }

  const frameIds = new Set(
    elements.filter((el) => el.type === "frame").map((el) => el.id)
  );
  const isInFrame = (el: SceneElement) =>
    el.frameId !== null && frameIds.has(el.frameId);

  const topLevel = elements.filter(
    (el) => frameIds.has(el.id) || (headings.has(el.id) && !isInFrame(el))
  );

  return inOutlineOrder(elements, topLevel).flatMap((element) => {
    if (element.type !== "frame") {
      return [headings.get(element.id)!];
    }
    const children = elements.filter(
      (el) => el.frameId === element.id && headings.has(el.id)
    );
    return [
      { id: element.id, title: element.name || "Untitled frame", level: 0 },
      ...inOutlineOrder(elements, children).map((el) => {
        const heading = headings.get(el.id)!;
        return { ...heading, level: heading.level + 1 };
      }),
    ];
  });
}

const SHAPES = new Set(["rectangle", "ellipse", "diamond", "frame", "image"]);

const area = (el: SceneElement) => el.width * el.height;

const encloses = (outer: SceneElement, inner: SceneElement) =>
  outer.id !== inner.id &&
  outer.x <= inner.x &&
  outer.y <= inner.y &&
  outer.x + outer.width >= inner.x + inner.width &&
  outer.y + outer.height >= inner.y + inner.height;

/**
 * The shape a heading titles: the smallest one around it in which no other
 * heading has the same or a higher rank. A box that only holds the heading as
 * its label is used when there is no such shape around that box.
 */
export function findSection(
  elements: SceneElements,
  id: string
): SceneElement | undefined {
  const text = elements.find((el) => el.id === id);
  const heading = text && parseHeading(text);
  if (!text || !heading) return undefined;

  const rivals = elements.filter((el) => {
    const other = el.id !== id && parseHeading(el);
    return other && other.level <= heading.level;
  });
  const labelBoxId = text.type === "text" ? text.containerId : null;
  const [section] = elements
    .filter(
      (el) =>
        SHAPES.has(el.type) &&
        el.id !== labelBoxId &&
        encloses(el, text) &&
        !rivals.some((rival) => encloses(el, rival))
    )
    .sort((a, b) => area(a) - area(b));
  return section ?? elements.find((el) => el.id === labelBoxId);
}

/**
 * Element id from a "Copy link to object" link. The webview host may differ
 * between sessions, so accept any vscode-webview:// host.
 */
export function getElementLinkTarget(link: string | null): string | null {
  if (!link) return null;
  if (!link.startsWith("vscode-webview:") && !isElementLink(link)) return null;
  try {
    return new URL(link).searchParams.get("element");
  } catch {
    return null;
  }
}

/** Space in px to the left and right of a section that fills the view. */
const FIT_MARGIN = 8;

export function jumpToElement(
  api: ExcalidrawImperativeAPI,
  id: string
): boolean {
  // Element links can point at a group as well as a single element
  const target = api
    .getSceneElements()
    .filter((el) => el.id === id || el.groupIds.includes(id));
  if (!target.length) return false;
  const { width, height } = api.getAppState();
  const sidebarWidth =
    document.querySelector<HTMLElement>(".excalidraw .sidebar")?.offsetWidth ??
    0;
  // Keep the target clear of the toolbar, and of the sidebar unless it covers
  // most of the editor
  const offsets = {
    top: 72,
    right: sidebarWidth < width * 0.7 ? sidebarWidth : 0,
    bottom: 8,
    left: 0,
  };
  const [x1, y1, x2, y2] = getCommonBounds(target);
  const zoom = Math.min(
    (width - offsets.left - offsets.right - 2 * FIT_MARGIN) / (x2 - x1),
    (height - offsets.top - offsets.bottom) / (y2 - y1),
    1
  );
  api.scrollToContent(target, {
    fitToContent: true,
    animate: true,
    duration: 300,
    canvasOffsets: offsets,
    // Excalidraw rounds the fitted zoom down to a multiple of 10%, which can
    // halve the size of a large section, so pin the exact value instead
    minZoom: zoom,
    maxZoom: zoom,
  });
  return true;
}

export function TocSidebar({ api }: { api?: ExcalidrawImperativeAPI }) {
  const [items, setItems] = useState<TocItem[]>([]);

  useEffect(() => {
    if (!api) return;
    let previous = "";
    const update = () => {
      const next = buildToc(api.getSceneElements());
      const key = JSON.stringify(next);
      if (key !== previous) {
        previous = key;
        setItems(next);
      }
    };
    // onChange also fires while panning, so wait for a quiet moment
    let timer: number | undefined;
    const unsubscribe = api.onChange(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(update, 200);
    });
    update();
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [api]);

  return (
    <DefaultSidebar>
      <DefaultSidebar.TabTriggers>
        <Sidebar.TabTrigger tab={TOC_TAB} title="Table of contents">
          <span aria-label="Table of contents">TOC</span>
        </Sidebar.TabTrigger>
      </DefaultSidebar.TabTriggers>
      <Sidebar.Tab tab={TOC_TAB}>
        {items.length ? (
          <nav className="toc" aria-label="Table of contents">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                style={{ paddingLeft: 12 + item.level * 16 }}
                onClick={() => {
                  if (!api) return;
                  const section = findSection(api.getSceneElements(), item.id);
                  jumpToElement(api, section?.id ?? item.id);
                }}
              >
                {item.title}
              </button>
            ))}
          </nav>
        ) : (
          <p className="toc-empty">
            Add a frame, or a text that starts with “# ”, to see it here.
          </p>
        )}
      </Sidebar.Tab>
    </DefaultSidebar>
  );
}
