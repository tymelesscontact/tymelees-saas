-- Xyra - Espaces de stockage prives du Chat et du Club d'affaires
-- club-documents : documents echanges entre membres du Club (app/api/club-document, app/api/club-messages).
-- chat-fichiers  : fichiers et messages vocaux du Chat (app/api/chat, action lien_fichier).
-- Absents de la base TEST le 23/12/2026. Script additif, sans effet s'ils existent deja.
-- Prives tous les deux, sans regle d'acces : seul le serveur y lit et y ecrit, et chaque fichier
-- n'est ouvert que par un lien temporaire apres controle de la conversation.

insert into storage.buckets (id, name, public)
values ('club-documents', 'club-documents', false),
       ('chat-fichiers', 'chat-fichiers', false)
on conflict (id) do nothing;

-- Verification : chat-fichiers et club-documents doivent apparaitre avec public = false
select id, public, created_at from storage.buckets order by id;
