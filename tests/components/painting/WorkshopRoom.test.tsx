import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { WorkshopRoom } from "@/components/painting/WorkshopRoom";
import { useGameStore } from "@/store";
import { big } from "@/core/bigNumber";
import { createBaseStats } from "@/core/workerModel";
import { setSeed } from "@/core/rng";
import type { Item } from "@/store/workshopSlice";

const sampleBrush: Item = {
  id: "test-brush-1",
  slot: "brush",
  tier: "magic",
  affixes: [
    { kind: "+sell_price%", magnitude: 12 },
    { kind: "+speed%", magnitude: 8 },
  ],
  fuseCount: 0,
};

const critChunksBrush: Item = {
  id: "test-brush-crit",
  slot: "brush",
  tier: "magic",
  affixes: [{ kind: "+crit_chunks", magnitude: 3 }],
  fuseCount: 0,
};

beforeEach(() => {
  useGameStore.setState({
    gold: big(0),
    inventory: [],
    equipped: {},
    workshopLevel: 1,
    workshopXp: 0,
    purchasedNodes: {},
    sellPriceLevel: 0,
    speedLevel: 0,
    critLevel: 0,
    comboLevel: 0,
    canvasTier: 1,
    roster: [],
    completedResearches: {},
    completedAchievements: {},
  });
  setSeed(42);
});

describe("<WorkshopRoom />", () => {
  it("renders the workshop level header (Lv 1)", () => {
    render(<WorkshopRoom />);
    expect(screen.getByText(/Lv\s*1/i)).toBeInTheDocument();
  });

  it("renders the XP progress (0 / 8 at L1)", () => {
    render(<WorkshopRoom />);
    expect(screen.getByText(/0\s*\/\s*8/)).toBeInTheDocument();
  });

  it("renders craft button with current cost (100g at L1)", () => {
    render(<WorkshopRoom />);
    const btn = screen.getByTestId("craft-button");
    expect(btn).toHaveTextContent(/100/);
  });

  it("craft button disabled when gold insufficient", () => {
    useGameStore.setState({ gold: big(50) });
    render(<WorkshopRoom />);
    expect(screen.getByTestId("craft-button")).toBeDisabled();
  });

  it("craft button enabled when gold sufficient and inventory not full", () => {
    useGameStore.setState({ gold: big(200) });
    render(<WorkshopRoom />);
    expect(screen.getByTestId("craft-button")).not.toBeDisabled();
  });

  it("clicking craft adds an item to inventory", () => {
    useGameStore.setState({ gold: big(200) });
    render(<WorkshopRoom />);
    fireEvent.pointerDown(screen.getByTestId("craft-button"));
    expect(useGameStore.getState().inventory.length).toBe(1);
  });

  it("inventory item card shows tier label + slot kind badge + affix list", () => {
    useGameStore.setState({ inventory: [sampleBrush] });
    render(<WorkshopRoom />);
    const equip = screen.getByTestId(`inventory-equip-${sampleBrush.id}`);
    expect(equip).toHaveTextContent(/magic/i);
    expect(equip).toHaveTextContent(/brush/i);
    expect(equip).toHaveTextContent("$12%");
    expect(equip).toHaveTextContent("»8%");
  });

  it("inventory item has data-tier matching its tier", () => {
    useGameStore.setState({ inventory: [sampleBrush] });
    render(<WorkshopRoom />);
    expect(screen.getByTestId(`inventory-equip-${sampleBrush.id}`)).toHaveAttribute("data-tier", "magic");
  });

  it("equipped panel shows one row per unlocked slot kind (only 'brush' default)", () => {
    render(<WorkshopRoom />);
    expect(screen.getByTestId("slot-brush")).toBeInTheDocument();
    expect(screen.queryByTestId("slot-palette")).not.toBeInTheDocument();
  });

  it("equipped panel shows palette slot when gear_up purchased", () => {
    useGameStore.setState({ purchasedNodes: { gear_up: 1 } });
    render(<WorkshopRoom />);
    expect(screen.getByTestId("slot-palette")).toBeInTheDocument();
  });

  it("clicking an inventory item with matching slot equips it", () => {
    useGameStore.setState({ inventory: [sampleBrush] });
    render(<WorkshopRoom />);
    fireEvent.click(screen.getByTestId(`inventory-equip-${sampleBrush.id}`));
    expect(useGameStore.getState().equipped.brush?.id).toBe(sampleBrush.id);
  });

  it("clicking an equipped slot unequips that slot", () => {
    useGameStore.setState({ equipped: { brush: sampleBrush } });
    render(<WorkshopRoom />);
    fireEvent.click(screen.getByTestId("slot-unequip-brush"));
    expect(useGameStore.getState().equipped.brush).toBeUndefined();
  });

  it("right-clicking an inventory item discards it", () => {
    useGameStore.setState({ inventory: [sampleBrush] });
    render(<WorkshopRoom />);
    fireEvent.contextMenu(screen.getByTestId(`inventory-equip-${sampleBrush.id}`));
    expect(useGameStore.getState().inventory).toEqual([]);
  });

  it("+crit_chunks equipped chip renders as ⚡3% (magnitude is now a percent)", () => {
    useGameStore.setState({ equipped: { brush: critChunksBrush } });
    render(<WorkshopRoom />);
    const btn = screen.getByTestId("slot-unequip-brush");
    // crit_chunks magnitude is now read as a percent, so the chip shows a % suffix.
    expect(btn.textContent).toContain("⚡3%");
  });

  it("+crit_chunks inventory chip renders as ⚡3% (magnitude is now a percent)", () => {
    useGameStore.setState({ inventory: [critChunksBrush] });
    render(<WorkshopRoom />);
    const btn = screen.getByTestId(`inventory-equip-${critChunksBrush.id}`);
    expect(btn.textContent).toContain("⚡3%");
  });

  describe("upgrade indicator", () => {
    const brushWith = (id: string, sell: number): Item => ({
      id, slot: "brush", tier: "magic",
      affixes: [{ kind: "+sell_price%", magnitude: sell }],
      fuseCount: 0,
    });

    it("marks an inventory item for an empty unlocked slot as an upgrade", () => {
      const b = brushWith("up-empty", 10);
      useGameStore.setState({ inventory: [b] });
      render(<WorkshopRoom />);
      expect(screen.getByTestId("inventory-equip-up-empty")).toHaveAttribute("data-upgrade", "true");
    });

    it("marks a strictly better item as an upgrade", () => {
      useGameStore.setState({ equipped: { brush: brushWith("eq", 20) }, inventory: [brushWith("better", 30)] });
      render(<WorkshopRoom />);
      expect(screen.getByTestId("inventory-equip-better")).toHaveAttribute("data-upgrade", "true");
    });

    it("does not mark a worse or identical item", () => {
      useGameStore.setState({
        equipped: { brush: brushWith("eq", 20) },
        inventory: [brushWith("worse", 10), brushWith("same", 20)],
      });
      render(<WorkshopRoom />);
      expect(screen.getByTestId("inventory-equip-worse")).not.toHaveAttribute("data-upgrade");
      expect(screen.getByTestId("inventory-equip-same")).not.toHaveAttribute("data-upgrade");
    });

    it("does not mark an item for a locked slot", () => {
      const hat: Item = {
        id: "hat-1", slot: "hat", tier: "magic",
        affixes: [{ kind: "+sell_price%", magnitude: 10 }], fuseCount: 0,
      };
      useGameStore.setState({ inventory: [hat], purchasedNodes: {} });
      render(<WorkshopRoom />);
      expect(screen.getByTestId("inventory-equip-hat-1")).not.toHaveAttribute("data-upgrade");
    });

    it("keeps the verdict when roster entries change but their stats refs do not", () => {
      const w = {
        id: "w1", classId: "base", level: 1, xp: big(0), stats: createBaseStats(),
        mastery: 0, strokesThisRun: 0, name: "w1", avatar: 1,
      };
      useGameStore.setState({
        roster: [w],
        equipped: { brush: brushWith("eq", 20) },
        inventory: [brushWith("better", 30)],
      });
      render(<WorkshopRoom />);
      expect(screen.getByTestId("inventory-equip-better")).toHaveAttribute("data-upgrade", "true");
      act(() => {
        useGameStore.setState({ roster: [{ ...w, strokesThisRun: w.strokesThisRun + 1 }] });
      });
      expect(screen.getByTestId("inventory-equip-better")).toHaveAttribute("data-upgrade", "true");
    });

    it("the swapped-out item does not glow after equipping the upgrade", () => {
      useGameStore.setState({ equipped: { brush: brushWith("old", 20) }, inventory: [brushWith("new", 30)] });
      render(<WorkshopRoom />);
      fireEvent.click(screen.getByTestId("inventory-equip-new"));
      expect(screen.getByTestId("inventory-equip-old")).not.toHaveAttribute("data-upgrade");
    });
  });
});
