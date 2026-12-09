import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { MockSource } from "../../api/mockSource";
import { MutawifApp } from "../MutawifApp";

afterEach(() => {
  history.replaceState(null, "", "/");
});

/** The link and badge the demo's staff app makes for its first Mutawif (Jakarta and Makassar). */
async function secrets() {
  const src = new MockSource();
  const m = (await src.mutawifs()).find((x) => x.name === "Abdullah Ghamdi")!;
  return { link: (await src.mutawifLink(m.id)).token, badge: (await src.mutawifCard(m.id)).code };
}

describe("the Mutawif's page", () => {
  it("opens their groups and the calls for help from their pilgrims only", async () => {
    history.replaceState(null, "", `/#${(await secrets()).link}`);
    render(<MutawifApp />);
    expect(await screen.findByRole("heading", { name: "Assalamu alaikum, Abdullah Ghamdi" })).toBeInTheDocument();
    const calls = screen.getByRole("region", { name: "Calls for help" });
    /* the sample's open "lost" in the Jakarta group; Lahore's SOS is someone else's group */
    expect(within(calls).getByText("Lost")).toBeInTheDocument();
    expect(within(calls).queryByText("SOS")).toBeNull();
    expect(within(calls).getByRole("link", { name: "Call them" }).getAttribute("href")).toMatch(/^tel:966/);
    await userEvent.click(within(calls).getByRole("button", { name: "I'm going to them" }));
    expect(await within(calls).findByText("Office knows you're going")).toBeInTheDocument();
    /* two groups, the last count at the bus, and a call button for each pilgrim with a phone */
    expect(screen.getAllByRole("tab").map((x) => x.textContent)).toEqual(["Jakarta Umrah", "Makassar Umrah"]);
    expect(screen.getByText(/^Last count: Bus at \d\d:\d\d: 38 of 39 here$/)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /^Call (?!them)/ }).length).toBe(39);
  });

  it("counts the group by tapping names and reports the ones missing", async () => {
    history.replaceState(null, "", `/#${(await secrets()).link}`);
    render(<MutawifApp />);
    await userEvent.click(await screen.findByRole("button", { name: "Start a headcount" }));
    await userEvent.type(screen.getByLabelText("Note (optional)"), "Quba Mosque");
    await userEvent.click(screen.getByRole("button", { name: "Bus" }));
    expect(await screen.findByText("0 of 39 here")).toBeInTheDocument();
    const here = screen.getAllByRole("button", { name: "Here" });
    /* the last three: Agus Lestari, already reported lost, sorts near the top and stays missing */
    for (const b of here.slice(-3)) await userEvent.click(b);
    expect(await screen.findByText("3 of 39 here")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Finish the count" }));
    expect(screen.getByText("36 not here. Tell the operations room they are missing?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Finish and report 36 missing" }));
    /* the one already being looked for is not reported twice */
    expect(await screen.findByText("Count saved. 35 reported to the operations room as missing.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Calls for help (36)" })).toBeInTheDocument();
    expect(screen.getByText(/^Last count: Bus at \d\d:\d\d: 3 of 39 here · 35 reported missing$/)).toBeInTheDocument();
  });

  it("reads a Rafeeq card made in the demo, and refuses one from another group", async () => {
    const src = new MockSource();
    const m = (await src.mutawifs()).find((x) => x.name === "Abdullah Ghamdi")!;
    const { SampleMutawif } = await import("../sample");
    const page = new SampleMutawif((await src.mutawifLink(m.id)).token);
    const g = (await page.me()).groups[0];
    const h = (await page.start(g.id, "hotel", null)).groups[0].headcount!;
    const mine = await src.issueRafeeqCard(g.pilgrims[0].id);
    const r = await page.scan(h.id, `https://example.org/index.html#${mine.token}`);
    expect(r.scanned).toMatchObject({ id: g.pilgrims[0].id, already: false });
    expect((await page.scan(h.id, mine.token)).scanned.already).toBe(true);
    const lahore = (await src.pilgrims({ group_id: "g-U-PK-0318" } as never)).items[0];
    await expect(page.scan(h.id, (await src.issueRafeeqCard(lahore.id)).token)).rejects.toThrow(/is in group U-PK-0318, not this one/);
    await expect(page.scan(h.id, "https://example.org")).rejects.toThrow("this is not a Rafeeq card");
  });
});

describe("the Mutawif's badge", () => {
  it("says whose card it is and that it is valid, and nothing about pilgrims", async () => {
    history.replaceState(null, "", `/#${(await secrets()).badge}`);
    render(<MutawifApp />);
    expect(await screen.findByText("✓ Valid Mutawif card")).toBeInTheDocument();
    expect(screen.getByText("Abdullah Ghamdi")).toBeInTheDocument();
    expect(screen.getByText("Jakarta Umrah")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Call/ })).toBeNull();
  });
});
