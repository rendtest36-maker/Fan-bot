# Fan Channel Bot — Railway setup

## කලින් ඕන දේවල්
1. Bot එකට වෙනම WhatsApp number එකක් (ප්‍රධාන number එක එපා, ban වෙන්න පුළුවන්)
2. ඒ number එක channel එකේ **admin** කරන්න
3. themoviedb.org එකේ free account එකක් → Settings → API → API Key
4. GitHub account එකක් සහ Railway account එකක් (Railway free credit සීමිතයි, පස්සේ ගෙවන්න වෙන්න පුළුවන්)

## Deploy
1. GitHub එකේ **private** repository එකක් හදලා මේ files 4 upload කරන්න
2. Railway → New Project → Deploy from GitHub repo
3. Service → Variables:
   - `BOT_NUMBER` = 947XXXXXXXX (bot number, + නැතුව)
   - `OWNER_NUMBER` = 947XXXXXXXX (ඔයාගේ number. admins කිහිපයක් නම් comma වලින්)
   - `TMDB_KEY` = ඔයාගේ key එක
4. Service එකට **Volume** එකක් add කරන්න, mount path: `/data` (නැත්නම් restart වෙද්දි login සහ settings නැති වෙනවා)
5. Redeploy → **Deploy Logs** එකේ `PAIRING CODE` එක බලන්න
6. Bot phone එකේ: WhatsApp → Linked devices → Link a device → Link with phone number → code එක ගහන්න

## පටන් ගන්න
Owner number එකෙන් bot number එකට:

    .menu
    .setchannel https://whatsapp.com/channel/XXXX
    .time 09:00 20:00
    .mode auto

## දැනගන්න
- Channel එකට යන හැම TikTok video එකකම creator ගේ නම වදිනවා. Creators ලා අයින් කරන්න කිව්වොත් අයින් කරන්න.
- TikTok download/search එක unofficial service එකක් (tikwm.com). වැඩ නොකර යන්න පුළුවන්.
- Films සහ birthday එන්නේ TMDB එකෙන්. Preview එක බලලා `.ok` දෙන්න.
- React එක bot number එකෙන් එක පාරයි.
