import { Controller, Get, Inject, Param, ParseUUIDPipe } from "@nestjs/common";
import { LocationsService } from "./locations.service.js";

/**
 * The driver's location picker (US-137). Public: a driver chooses where to park
 * before signing in. Only what a passer-by could see at the gate is returned.
 */
@Controller("locations")
export class LocationsController {
  constructor(@Inject(LocationsService) private readonly locations: LocationsService) {}

  @Get()
  list() {
    return this.locations.list();
  }

  @Get(":id")
  get(@Param("id", ParseUUIDPipe) id: string) {
    return this.locations.get(id);
  }
}
