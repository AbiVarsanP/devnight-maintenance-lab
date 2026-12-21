import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { app, tasks } from "../src/app.js";

afterEach(() => {
  tasks.length = 0;
});

describe("Maintenance API", () => {
  it("returns a healthy status", async () => {
    const response = await request(app).get("/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("returns an empty task list initially", async () => {
    const response = await request(app).get("/tasks");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ tasks: [], total: 0 });
  });

  it("creates a task through the API", async () => {
    const response = await request(app)
      .post("/tasks")
      .send({
        title: "Improve test coverage",
        description: "Add API integration tests.",
      });

    expect(response.status).toBe(201);
    expect(response.body.task.title).toBe("Improve test coverage");
    expect(response.body.task.status).toBe("pending");
  });

  it("rejects a task with an empty title", async () => {
    const response = await request(app)
      .post("/tasks")
      .send({ title: " ", description: "Valid description" });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Task title is required.");
  });

  it("rejects a task with an empty description", async () => {
    const response = await request(app)
      .post("/tasks")
      .send({ title: "Valid title", description: " " });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Task description is required.");
  });

  it("does not disclose the Express version header", async () => {
    const response = await request(app).get("/health");

    expect(response.headers["x-powered-by"]).toBeUndefined();
  });
});
