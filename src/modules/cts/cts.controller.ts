import { Controller, Get, Query } from "@nestjs/common";
import { CtsService } from "./cts.service";

@Controller("cts")
export class CtsController {
  constructor(private readonly cts: CtsService) {}

  /** ?ids=a,b,c: the direction of each letter (or delivery task) the caller can see. */
  @Get("directions")
  directions(@Query("ids") ids?: string) {
    return this.cts.directions(
      (ids ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }

  @Get("parties")
  parties() {
    return this.cts.parties();
  }
}
