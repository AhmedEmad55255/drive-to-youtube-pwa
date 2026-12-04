# مِسوّدة — من Google Drive إلى YouTube

تطبيق ويب تقدمي (PWA) ثابت، عربي RTL، ينقل فيديو من Google Drive إلى قناتك على YouTube كـ **Private** أو **Unlisted** لتراجعه وتنشره يدويًا من YouTube Studio.

## النشر والتشغيل

- لا يوجد خادم أو قاعدة بيانات أو حزمة بناء؛ الملفات تعمل مباشرة عبر HTTPS.
- يُنشر تلقائيًا على GitHub Pages من الفرع `main` بواسطة GitHub Actions.
- بعد النشر، افتح الموقع على الهاتف واختر **إضافة إلى الشاشة الرئيسية** (Android) أو **مشاركة ← إضافة إلى الشاشة الرئيسية** (iPhone).

## إعداد Google Cloud

1. أنشئ مشروعًا من [Google Cloud Console](https://console.cloud.google.com/).
2. فعّل **Google Drive API** و**YouTube Data API v3**.
3. أعدّ شاشة موافقة OAuth، وأضف حسابك كمستخدم اختباري إذا كان التطبيق في وضع Testing.
4. أنشئ OAuth Client ID من نوع **Web application**.
5. أضف أصل GitHub Pages إلى **Authorized JavaScript origins**. مثال: `https://OWNER.github.io` (لا تضع مسار المستودع ولا تحتاج Redirect URI مع تدفق Google Identity Services token).
6. أضف النطاقين في شاشة الوصول إلى البيانات:
   - `https://www.googleapis.com/auth/drive.readonly`
   - `https://www.googleapis.com/auth/youtube.upload`
7. أدخل Client ID في الإعدادات داخل التطبيق.

قد تتطلب صلاحيات Google شاشة موافقة أو إضافة مستخدمين اختباريين أو مراجعة/تحققًا من Google قبل الاستخدام العام. التطبيق غير معتمد أو تابع لـGoogle.

## الخصوصية والأمان

- Client ID وسجل الرفع فقط يُخزنان محليًا في `localStorage`.
- لا يُخزّن access token؛ يبقى في ذاكرة الصفحة فقط ويُمسح عند إعادة التحميل أو قطع الاتصال.
- لا تستخدم **Client Secret** مطلقًا؛ التطبيق عميل عام بلا خادم.
- ملفات الفيديو والصور تنتقل من المتصفح مباشرة إلى Google APIs، دون خادم وسيط.
- يُرسل الفيديو كـPrivate افتراضيًا، ويمكن اختيار Unlisted. النشر العام يتم يدويًا من YouTube Studio.
- يُحتفظ بالفيديو مؤقتًا في ذاكرة المتصفح أثناء النقل، لذا اترك الصفحة مفتوحة وتأكد من وجود ذاكرة واتصال كافيين.

## الاستخدام

1. أدخل OAuth Client ID واحفظه.
2. سجّل الدخول بحساب Google.
3. الصق رابط Drive أو معرّف الملف، وأدخل عنوان الفيديو.
4. اختر Private أو Unlisted ثم اضغط رفع.
5. افتح رابط YouTube Studio بعد اكتمال العملية.

السجل محلي على الجهاز ولا يتضمن رمز دخول أو ملف الفيديو.
