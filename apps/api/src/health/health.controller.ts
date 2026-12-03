import { Controller, Get, HttpStatus, Inject } from "@nestjs/common";
import type pg from "pg";
import { PG_POOL } from "../common/db.js";
import { ApiError } from "../common/errors.js";

/** Load balancer and uptime checks (NFR-SEC-12). Says nothing about the system beyond "up". */
@Controller("health")
export class HealthController {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  @Get()
  async check() {
    try {
      await this.pool.query("SELECT 1");
    } catch {
      throw new ApiError(HttpStatus.SERVICE_UNAVAILABLE, "UNAVAILABLE", "Database unreachable.");
    }
    return { status: "ok" };
  }
}
