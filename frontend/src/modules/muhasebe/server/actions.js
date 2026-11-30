"use server";

import { refresh } from "next/cache";
import { requireAccounting } from "@/lib/auth";
import { toActionResult } from "@/modules/shared/server/actionResult";
import * as service from "./accountingService";

export async function saveAccounting(form) {
  return toActionResult(async () => {
    await requireAccounting();
    await service.saveAccounting(form);
    refresh();
  });
}

export async function removeTemplate(id) {
  return toActionResult(async () => {
    await requireAccounting();
    await service.removeTemplate(id);
    refresh();
  });
}

export async function archiveCategory(form) {
  return toActionResult(async () => {
    await requireAccounting();
    await service.archiveCategory(form.get("category"));
    refresh();
  });
}

export async function correctCashEntry(id, form) {
  return toActionResult(async () => {
    await requireAccounting();
    await service.correctCashEntry(id, form);
    refresh();
  });
}
