exports.handler = async () => {
  if (!process.env.KOLAY_GELSIN_STORE_ID) return { statusCode: 204, body: '' }
  const baseUrl = process.env.URL
  const secret = process.env.MNG_CRON_SECRET
  if (!baseUrl || !secret) return { statusCode: 500, body: 'Kolay Gelsin cron yapılandırması eksik' }

  const response = await fetch(new URL('/api/cargo/sync-kolay-gelsin', baseUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}` },
  })
  return { statusCode: response.status, body: await response.text() }
}

exports.config = { schedule: '*/30 * * * *' }
