import ReferralSourcePicker from "./ReferralSourcePicker";
import SourceIcon from "./SourceIcon";

const groups = [
  { name: "Ziyaret", tone: "traffic", metrics: [
    { key: "clicks", label: "Toplam tıklama" },
    { key: "uniqueVisitors", label: "Farklı ziyaretçi" },
  ] },
  { name: "Randevu", tone: "booking", metrics: [
    { key: "requests", label: "Randevu talebi" },
    { key: "unapproved", label: "Onaylanmadı" },
  ] },
  { name: "Durum", tone: "outcome", metrics: [
    { key: "attended", label: "Geldi", status: "arrived" },
    { key: "noShow", label: "Gelmedi", status: "missed" },
    { key: "waiting", label: "Bekliyor", status: "pending" },
  ] },
  { name: "İptal", tone: "cancellations", metrics: [
    { key: "customerCancelled", label: "Müşteri iptali" },
    { key: "staffCancelled", label: "Yönetici iptali" },
  ] },
];
const countFormat = new Intl.NumberFormat("tr-TR");

export default function ReferralSources({ table }) {
  const shown = table.rows.filter((row) => row.visible);

  return (
    <section className="home-panel home-referrals" aria-labelledby="home-referrals-title">
      <div className="home-panel-head home-referrals-head">
        <div>
          <h2 id="home-referrals-title">Randevu kaynakları</h2>
          <p id="home-referrals-period" className="home-referrals-subtitle">Seçili kaynaklar · tüm dönem</p>
        </div>
        <div className="home-referrals-actions">
          <ReferralSourcePicker
            sources={table.rows.map(({ id, name, visible, icon, link }) => ({ id, name, visible, icon, link }))}
            canManageSources={table.canManageSources}
          />
        </div>
      </div>

      {shown.length ? (
        <div className="home-referrals-wrap">
          <table className="home-referrals-table" aria-describedby="home-referrals-period home-referrals-note">
            <colgroup span={1} className="home-referrals-source" />
            {groups.map((group) => (
              <colgroup key={group.tone} span={group.metrics.length} className={`home-referrals-${group.tone}`} />
            ))}
            <thead>
              <tr>
                <th scope="col" rowSpan={2} className="home-referrals-source-heading">Kaynak</th>
                {groups.map((group) => (
                  <th key={group.tone} scope="colgroup" colSpan={group.metrics.length} className={`home-referrals-group home-referrals-${group.tone}`}>
                    {group.name}
                  </th>
                ))}
              </tr>
              <tr>
                {groups.flatMap((group) => group.metrics.map((metric, index) => {
                  const total = metric.key === "uniqueVisitors"
                    ? table.uniqueVisitors
                    : shown.reduce((sum, row) => sum + row[metric.key], 0);
                  const formatted = total === null ? "—" : countFormat.format(total);
                  return (
                    <th key={metric.key} scope="col" aria-label={`${metric.label}, ${total === null ? "toplam alınamadı" : `toplam ${formatted}`}`} className={index === 0 ? "home-referrals-group-start" : undefined}>
                      <b className="home-referrals-metric-total">{formatted}</b>
                      {metric.label}
                    </th>
                  );
                }))}
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={row.id}>
                  <th scope="row">
                    <span className="home-source-name">
                      <SourceIcon icon={row.icon} />
                      <b>{row.name}</b>
                    </span>
                  </th>
                  {groups.flatMap((group) => group.metrics.map((metric, index) => (
                    <td key={metric.key} className={index === 0 ? "home-referrals-group-start" : undefined}>
                      {metric.status ? (
                        <span className={`home-source-count ${metric.status}`}>{countFormat.format(row[metric.key])}</span>
                      ) : countFormat.format(row[metric.key])}
                    </td>
                  )))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="home-referrals-empty">Gösterilecek kaynak seçilmemiş. &quot;Kaynakları seç&quot; ile listeye kaynak ekleyin.</p>
      )}
      <p id="home-referrals-note" className="home-referrals-note">
        Geldi, Gelmedi ve Bekliyor her hastanın iptal edilmemiş ilk randevusunu sayar.
        Onaylanmadı, yanıtlanmadan süresi geçen talepleri gösterir. Yönetici iptaline reddedilen talepler de dahildir.
      </p>
    </section>
  );
}
