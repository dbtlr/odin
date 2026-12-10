import { Effect } from "effect";
import { expect, test } from "vite-plus/test";
import { serverStatus } from "../src/index.ts";

test("the server reports that Odin is running", async () => {
  const status = await Effect.runPromise(serverStatus);

  expect(status).toEqual({ name: "Odin", state: "running" });
});
