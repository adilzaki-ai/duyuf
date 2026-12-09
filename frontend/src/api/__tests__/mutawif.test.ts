import { describe, expect, it } from "vitest";
import { MockSource } from "../mockSource";

describe("Mutawifs in the sample", () => {
  it("lists them with their groups, and a group names its Mutawif", async () => {
    const m = new MockSource();
    const list = await m.mutawifs();
    expect(list).toHaveLength(5);
    const a = list.find((x) => x.name === "Abdullah Ghamdi")!;
    expect(a.groups.map((g) => g.code)).toEqual(["U-ID-0412", "U-ID-0430"]);
    expect((await m.group("g-U-ID-0412")).mutawif_name).toBe("Abdullah Ghamdi");
    /* moved to another group; a Mutawif who does not exist is refused */
    await m.updateGroup("g-U-BD-0310", { mutawif_id: a.id });
    expect((await m.mutawifs()).find((x) => x.id === a.id)!.groups).toHaveLength(3);
    await expect(m.updateGroup("g-U-BD-0310", { mutawif_id: "mu-nobody" })).rejects.toThrow(/no such Mutawif/);
  });

  it("makes links and badges, and switching off stops both", async () => {
    const m = new MockSource();
    const a = (await m.mutawifs())[0];
    expect((await m.mutawifLink(a.id)).token).toMatch(/^mw_sample\./);
    expect((await m.mutawifCard(a.id)).code).toMatch(/^mv_sample\./);
    const off = await m.updateMutawif(a.id, { active: false });
    expect([off.link_issued_at, off.card_issued_at]).toEqual([null, null]);
    await expect(m.mutawifLink(a.id)).rejects.toThrow(/switched off/);
    await expect(m.addMutawif({ name: "X", name_ar: null, phone: a.phone, languages: [], photo: null, active: true, note: null })).rejects.toThrow(/already exists/);
  });

  it("shows the Jakarta group's last count with the one missing", async () => {
    const m = new MockSource();
    const [h] = await m.groupHeadcounts("g-U-ID-0412");
    expect([h.place, h.here, h.expected, h.missing.map((p) => p.full_name)]).toEqual(["bus", 38, 39, ["Agus Lestari"]]);
  });
});
