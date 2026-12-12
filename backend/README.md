# خادم أكاديمية أهل القرآن

Cloudflare Worker + D1، والتسجيلات في Backblaze B2 خاص، والتشغيل للإدارة فقط عبر الـWorker.

أسرار الـWorker (تُضبط في Cloudflare فقط، لا تُكتب في الكود أو المستودع):
`SESSION_SECRET` و`ADMIN_PIN` و`B2_KEY_ID` و`B2_APPLICATION_KEY` و`B2_BUCKET`
و`B2_ENDPOINT` و`B2_REGION`.

ملحوظة نشر: هذه النسخة تضيف `GET /api/my-calls` (المكالمات الرنانة للمدرّسة/الطالب)
لرنين المكالمات الواردة في التطبيق؛ انشر `worker.js` على الـWorker الحالي
`ahl-al-quran-academy-api` مع الحفاظ على ربط D1 وكل الأسرار لتفعيلها.
