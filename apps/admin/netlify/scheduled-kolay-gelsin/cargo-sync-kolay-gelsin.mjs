export default async function syncKolayGelsin() {
  if (!process.env.KOLAY_GELSIN_STORE_ID) return new Response(null, { status: 204 })
  const baseUrl = process.env.URL
  const secret = process.env.MNG_CRON_SECRET
  if (!baseUrl || !secret) return new Response('Kolay Gelsin cron yapılandırması eksik', { status: 500 })

  const response = await fetch(new URL('/api/cargo/sync-kolay-gelsin', baseUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}` },
  })
  return response
}

export const config = { schedule: '*/30 * * * *' }
