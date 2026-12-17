alter table cc_settings add column if not exists connect_from text default '09:00', add column if not exists connect_to text default '21:00', add column if not exists connect_number text;
