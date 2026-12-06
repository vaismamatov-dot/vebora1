-- Аудит сайта: исправления опубликованного контента в CMS.
-- Только UPDATE существующих строк: ничего не удаляется, повторный запуск безопасен.
-- Названия карточек приведены к названиям сайтов, на которые они ведут;
-- добавлены короткие строки «задача → решение»; «Concept» заменён на «Демо-проект».

UPDATE portfolio_projects SET name = 'Aurora Coffee',
  description = 'Демо-сайт кофейни с меню и информацией о заведении.',
  details_json = json_set(details_json,
    '$.type', 'Демо-проект',
    '$.cardTask', 'Показать атмосферу, меню и контакты кофейни на одном сайте.',
    '$.cardSolution', 'Тёплый интерфейс с отдельными экранами меню и контактов.',
    '$.coverAlt', 'Обложка проекта Aurora Coffee: чашка кофе и тёплая типографика.',
    '$.solution', 'Контрастный кофейный интерфейс с отдельными экранами меню и контактов. Похожее интерактивное демо — в первом экране этого сайта.',
    '$.features', json('["Отдельные экраны меню и контактов","Адаптивная вёрстка для телефона","Цены в сумах"]'),
    '$.note', 'Демо-проект, а не заказ реальной кофейни. Цены и контакты приведены для примера; заказ, бронирование и оплата не подключены.'),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE slug = 'vebora-coffee';

UPDATE portfolio_projects SET name = 'BLACKLINE',
  description = 'Демо-сайт барбершопа с услугами и примерами цен.',
  details_json = json_set(details_json,
    '$.type', 'Демо-проект',
    '$.cardTask', 'Быстро показать стиль барбершопа, услуги и цены.',
    '$.cardSolution', 'Сдержанная палитра, крупная типографика и список услуг с ценами.',
    '$.coverAlt', 'Обложка проекта BLACKLINE с типографикой CUT THE NOISE.',
    '$.note', 'Демо-проект, а не реальный барбершоп. Цены на сайте BLACKLINE приведены для примера, онлайн-запись не подключена.'),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE slug = 'vebora-barber';

UPDATE portfolio_projects SET name = 'VAIS — портфолио',
  details_json = json_set(details_json,
    '$.type', 'Демо-проект',
    '$.cardTask', 'Собрать на одной странице «о себе», проекты и контакты.',
    '$.cardSolution', 'Портфолио с блоками проектов, технологий и связи.',
    '$.note', 'Личное портфолио разработчика VEBORA. Клиентские работы и результаты, которых не было, здесь не заявляются.'),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE slug = 'developer-portfolio';

UPDATE portfolio_projects SET
  description = 'Демо-сайт премиальной детейлинг-студии: уход за автомобилем, полировка кузова и защитные покрытия.',
  details_json = json_set(details_json,
    '$.type', 'Демо-проект',
    '$.cardTask', 'Представить услуги детейлинг-студии премиально и понятно.',
    '$.cardSolution', 'Сайт с отдельными разделами по уходу, полировке и защитным покрытиям.',
    '$.solution', 'Премиальный сайт с разделами по уходу за автомобилем, полировке и защитным покрытиям.',
    '$.note', 'Демо-проект. Обложка карточки — иллюстрация, а не скриншот сайта.'),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE slug = 'autoform';

UPDATE portfolio_projects SET name = 'NOIRÉ',
  description = 'Демо-сайт ресторана современной кухни.',
  details_json = json_set(details_json,
    '$.type', 'Демо-проект',
    '$.cardTask', 'Передать атмосферу ресторана ещё до визита.',
    '$.cardSolution', 'Атмосферный сайт ресторана современной кухни.',
    '$.coverAlt', 'Типографическая обложка проекта NOIRÉ.',
    '$.note', 'Демо-проект ресторана NOIRÉ.'),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE slug = 'noire';

-- Тарифы: без технических формулировок.
UPDATE services SET
  features_json = replace(features_json, 'Базовые состояния интерфейса', 'Проверка на телефоне и компьютере'),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE instr(features_json, 'Базовые состояния интерфейса') > 0;

UPDATE services SET
  features_json = replace(features_json, 'Форма заявки на базе текущей архитектуры', 'Форма заявки с уведомлением в Telegram'),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE instr(features_json, 'Форма заявки на базе текущей архитектуры') > 0;

UPDATE services SET
  included_text = replace(included_text, 'CTA и форма заявки с подключённым API', 'кнопки действия и форма заявки с уведомлениями в Telegram'),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE instr(included_text, 'форма заявки с подключённым API') > 0;
