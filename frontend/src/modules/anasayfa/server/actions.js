"use server";

import { refresh } from "next/cache";
import { requireAccounting, requireAdmin, requireStaff } from "@/lib/auth";
import { toActionResult } from "@/modules/shared/server/actionResult";
import * as homeService from "./homeService";

// The detail lists load when their window opens. Monthly totals are loaded with the page.

export async function loadSoldItems() {
  return toActionResult(async () => {
    await requireAccounting();
    return homeService.getSoldItems();
  });
}

export async function loadArrivedVisits() {
  return toActionResult(async () => {
    await requireStaff();
    return homeService.getArrivedVisits();
  });
}

export async function saveReferralVisibility(changes) {
  return toActionResult(async () => {
    await requireStaff();
    await homeService.setReferralVisibility(changes);
    refresh();
  });
}

// FormData, because an uploaded logo only travels to a Server Action inside form data. Fields: name, preset, icon.
export async function addReferralSource(formData) {
  return toActionResult(async () => {
    await requireAdmin();
    if (!(formData instanceof FormData)) throw new TypeError("Expected form data");
    const source = await homeService.addReferralSource({
      name: formData.get("name"),
      preset: formData.get("preset"),
      file: formData.get("icon"),
    });
    refresh();
    return source;
  });
}

export async function editReferralSource(id, formData) {
  return toActionResult(async () => {
    await requireAdmin();
    if (!(formData instanceof FormData)) throw new TypeError("Expected form data");
    await homeService.editReferralSource(id, {
      name: formData.get("name"),
      preset: formData.get("preset"),
      file: formData.get("icon"),
    });
    refresh();
  });
}

export async function removeReferralSource(id) {
  return toActionResult(async () => {
    await requireStaff();
    await homeService.removeReferralSource(id);
    refresh();
  });
}
