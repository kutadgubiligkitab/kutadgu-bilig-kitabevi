-- Stage 195 isolated cases: the shop list and search requests asked before and after.
CREATE SCHEMA check195;
CREATE TABLE check195.cases (n serial PRIMARY KEY, q jsonb NOT NULL);
CREATE TABLE check195.answers (run text, n integer, answer text);
CREATE FUNCTION check195.ask(q jsonb) RETURNS text LANGUAGE plpgsql AS $$
BEGIN RETURN public.query_public_book_catalog(q)::text;
EXCEPTION WHEN others THEN RETURN 'ERR ' || sqlstate || ' ' || sqlerrm; END $$;

INSERT INTO check195.cases (q) VALUES ('{}');
-- every sort, several pages
INSERT INTO check195.cases (q)
SELECT jsonb_build_object('sort', s, 'offset', o, 'limit', l)
FROM unnest(ARRAY['new','title','author','pricelow','price_low','pricehigh','price_high','bestseller','recommended','relevance','discover']) s,
     unnest(ARRAY[0, 24, 300]) o, unnest(ARRAY[1, 24, 100]) l;
-- words, parts of words, spelling variants, one typo, ISBN in both forms, translator, publisher, set volume, no match
INSERT INTO check195.cases (q)
SELECT jsonb_build_object('search', w, 'sort', s, 'limit', 100)
FROM unnest(ARRAY['تارىخ','رومان','تاررخ','گرامماتكا','تېبابەت ئىقتىساد','ئۆتكۈر','زوردۇن','تولۇق توپلام','قىسىم','ئەخمەت','نەشرىياتى',
                  '9789944101124','978-9944-10-112-4','9944101129','722803321X','9787228033215','%','تار%خ','12','a','zzzzqqq','  ', 'لۇغەت 5']) w,
     unnest(ARRAY['relevance','new','title','pricelow']) s;
-- filters
INSERT INTO check195.cases (q) VALUES
  ('{"category":"رومانلار","limit":100}'), ('{"category":"يوق"}'), ('{"source":"dictionary.html","sort":"title"}'),
  ('{"sources":["children.html","romanlar.html"],"limit":100}'), ('{"sources":[]}'),
  ('{"min_price":10,"max_price":20,"sort":"pricelow","limit":100}'), ('{"min_price":0,"max_price":0}'),
  ('{"recommended":true,"limit":100}'), ('{"bestseller":true,"sort":"bestseller","limit":100}'), ('{"new_only":true,"limit":100}'),
  ('{"ids":["book:1","2","group:1","111","group:5","book:151","999"]}'), ('{"ids":["group:2","book:3"],"sort":"title"}'), ('{"ids":[]}'),
  ('{"search":"رومان","category":"تارىخ","min_price":8,"sort":"relevance"}');
INSERT INTO check195.cases (q)
SELECT jsonb_build_object('credit_id', md5('i' || n)::uuid, 'credit_role', r, 'sort', 'title', 'limit', 100)
FROM generate_series(1, 40) n, unnest(ARRAY['author','translator','publisher']) r;
INSERT INTO check195.cases (q) SELECT jsonb_build_object('credit_id', md5('i' || n)::uuid) FROM generate_series(1, 6) n;
-- refused requests must be refused the same way
INSERT INTO check195.cases (q) VALUES ('{"sort":"x"}'), ('{"limit":0}'), ('{"limit":101}'), ('{"offset":-1}'),
  ('{"min_price":5,"max_price":1}'), ('{"min_price":"a"}'), ('{"sources":"x"}'), ('{"ids":{}}'), ('{"credit_role":"editor"}'), ('[]');
