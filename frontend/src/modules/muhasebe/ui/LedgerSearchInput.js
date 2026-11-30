"use client";

export default function LedgerSearchInput({ search }) {
  return <input className="search" type="search" name="q" defaultValue={search}
    placeholder="Ad, kategori veya açıklama ara" aria-label="Kasa defterinde ara"
    onChange={(event) => {
      const input = event.currentTarget;
      if (search && !input.value.trim()) input.form?.requestSubmit();
    }} />;
}
