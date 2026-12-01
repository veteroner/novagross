export function ReturnLabelButton({
  returnId,
  barcodeData,
  labelUrl,
}: {
  returnId: string
  barcodeData?: string | null
  labelUrl?: string | null
}) {
  const externalLabel = labelUrl && /^https?:\/\//i.test(labelUrl) && !labelUrl.includes('example.com')
    ? labelUrl
    : null

  if (!barcodeData && !externalLabel) return null

  return (
    <a
      href={externalLabel || `/api/returns/${returnId}/label`}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-1 inline-flex items-center gap-1 rounded bg-orange-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-orange-700"
    >
      🖨️ İade Kargo Barkodunu Yazdır
    </a>
  )
}
