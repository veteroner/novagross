import { createClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const labelHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
}

export async function GET(_request: Request, { params }: { params: { returnId: string } }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    return new Response('İade etiketini açmak için giriş yapın.', { status: 401, headers: labelHeaders })
  }

  const { data: label, error } = await (supabase as any)
    .from('return_requests')
    .select('return_barcode_data')
    .eq('id', params.returnId)
    .eq('user_id', user.id)
    .in('status', ['approved', 'refunded'])
    .maybeSingle()

  if (error && error.code !== '22P02') {
    return new Response('İade etiketi şu anda açılamıyor.', { status: 500, headers: labelHeaders })
  }
  if (!label?.return_barcode_data) {
    return new Response('İade etiketi bulunamadı.', { status: 404, headers: labelHeaders })
  }

  const base64 = (label.return_barcode_data as string)
    .replace(/^\s*data:(?:application\/pdf|image\/png);base64,/i, '')
    .replace(/\s/g, '')
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return new Response('İade etiketi okunamadı.', { status: 422, headers: labelHeaders })
  }

  if (base64.startsWith('JVBERi0')) {
    return new Response(Uint8Array.from(Buffer.from(base64, 'base64')), {
      headers: {
        ...labelHeaders,
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="iade-kargo-etiketi.pdf"',
      },
    })
  }

  if (!base64.startsWith('iVBORw0KGgo')) {
    return new Response('İade etiketi okunamadı.', { status: 422, headers: labelHeaders })
  }

  return new Response(`<!doctype html>
<html lang="tr">
  <meta charset="utf-8">
  <title>İade Kargo Barkodu</title>
  <style>
    body { text-align: center; font-family: sans-serif }
    img { display: block; max-width: 100%; height: auto; margin: 1rem auto }
    @media print { button { display: none } }
  </style>
  <h1>İade Kargo Barkodu</h1>
  <img alt="İade kargo barkodu" src="data:image/png;base64,${base64}">
  <button type="button">Yazdır</button>
  <script>
    const image = document.querySelector('img')
    const button = document.querySelector('button')
    button.addEventListener('click', () => window.print())
    image.addEventListener('error', () => {
      image.replaceWith('İade etiketi okunamadı.')
      button.remove()
    })
    window.addEventListener('load', () => {
      if (image.naturalWidth) window.print()
    })
  </script>
</html>`, {
    headers: {
      ...labelHeaders,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  })
}
