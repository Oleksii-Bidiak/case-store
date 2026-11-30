import { QueryClient } from "@tanstack/react-query";
import { replaceListItem } from "./replace-list-item";

type Row = { id: string; updatedAt: string };

describe("replaceListItem (TASK-2673)", () => {
  it("replaces the row by id in every cached page under the prefix", () => {
    const client = new QueryClient();
    client.setQueryData(["/api/admin/things"], {
      data: [
        { id: "a", updatedAt: "v1" },
        { id: "b", updatedAt: "v1" },
      ],
      meta: { total: 2 },
    });
    client.setQueryData(["/api/admin/things", { page: 2 }], {
      data: [{ id: "a", updatedAt: "v1" }],
      meta: { total: 1 },
    });

    replaceListItem<Row>(client, ["/api/admin/things"], {
      id: "a",
      updatedAt: "v2",
    });

    expect(client.getQueryData(["/api/admin/things"])).toEqual({
      data: [
        { id: "a", updatedAt: "v2" },
        { id: "b", updatedAt: "v1" },
      ],
      meta: { total: 2 },
    });
    expect(client.getQueryData(["/api/admin/things", { page: 2 }])).toEqual({
      data: [{ id: "a", updatedAt: "v2" }],
      meta: { total: 1 },
    });
  });

  it("leaves a page without the row, another list and a non-list entry alone", () => {
    const client = new QueryClient();
    const without = { data: [{ id: "b", updatedAt: "v1" }], meta: {} };
    const other = { data: [{ id: "a", updatedAt: "v1" }] };
    const notAList = { data: { id: "a", updatedAt: "v1" } };
    client.setQueryData(["/api/admin/things", { page: 3 }], without);
    client.setQueryData(["/api/admin/other"], other);
    client.setQueryData(["/api/admin/things", "detail"], notAList);

    replaceListItem<Row>(client, ["/api/admin/things"], {
      id: "a",
      updatedAt: "v2",
    });

    expect(client.getQueryData(["/api/admin/things", { page: 3 }])).toBe(
      without,
    );
    expect(client.getQueryData(["/api/admin/other"])).toBe(other);
    expect(client.getQueryData(["/api/admin/things", "detail"])).toBe(notAList);
  });
});
