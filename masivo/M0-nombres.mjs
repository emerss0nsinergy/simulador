// Nombres de los clientes del lote PMORA: personajes y celebridades conocidos, para que el ambiente de pruebas sea familiar.
// Formato "Nombre|Apellido" (el nombre artistico o de pila va a la izquierda). Sin repetidos: M0 lo valida al arrancar.
// Si el lote pide mas contratos que nombres, los nombres se reciclan (ver M0-generar-lote.mjs).
//
// Para agregar gente: sume una linea al grupo que corresponda; no repita un "Nombre|Apellido".

/** Cliente que siempre existe en el lote: es el contrato PMORA-0001. */
export const PERSONA_OBLIGATORIA = 'Messi|Ronaldo';

const GRUPOS = {
  futbol: [
    'Diego|Maradona', 'Pelé|Nascimento', 'Neymar|da Silva', 'Kylian|Mbappé', 'Erling|Haaland', 'Luka|Modric', 'Zinedine|Zidane',
    'Ronaldinho|Gaúcho', 'Thierry|Henry', 'David|Beckham', 'Andrés|Iniesta', 'Xavi|Hernández', 'Iker|Casillas', 'Sergio|Ramos',
    'Gerard|Piqué', 'Robert|Lewandowski', 'Mohamed|Salah', 'Vinícius|Júnior', 'Jude|Bellingham', 'Karim|Benzema', 'Radamel|Falcao',
    'James|Rodríguez', 'Carlos|Valderrama', 'René|Higuita', 'Faustino|Asprilla', 'Freddy|Rincón', 'Luis|Díaz', 'Juan|Cuadrado',
    'David|Ospina', 'Mario|Yepes', 'Paolo|Maldini', 'Roberto|Baggio', 'Johan|Cruyff', 'Franz|Beckenbauer', 'Andrea|Pirlo',
    'Gianluigi|Buffon', 'Ronaldo|Nazário', 'Rivaldo|Ferreira', 'Kaká|Leite', 'Alisson|Becker', 'Ángel|Di María', 'Sergio|Agüero',
    'Luis|Suárez', 'Edinson|Cavani', 'Cuauhtémoc|Blanco', 'Hugo|Sánchez', 'Rafael|Márquez', 'Chicharito|Hernández',
    'Guillermo|Ochoa', 'Son|Heung-min', 'Kevin|De Bruyne', 'Harry|Kane', 'Wayne|Rooney', 'Steven|Gerrard', 'Eric|Cantona',
    'Ruud|Gullit', 'George|Weah', 'Samuel|Eto\'o', 'Didier|Drogba', 'Lamine|Yamal', 'Pedri|González', 'Gavi|Páez',
    'Thibaut|Courtois', 'Manuel|Neuer', 'Cristian|Zapata', 'Jackson|Martínez', 'Teófilo|Gutiérrez', 'Mateus|Uribe',
  ],
  formula1: [
    'Lewis|Hamilton', 'Max|Verstappen', 'Ayrton|Senna', 'Michael|Schumacher', 'Fernando|Alonso', 'Sebastian|Vettel', 'Charles|Leclerc',
    'Lando|Norris', 'Juan Pablo|Montoya', 'Checo|Pérez', 'Kimi|Räikkönen', 'Alain|Prost', 'Niki|Lauda', 'Nico|Rosberg',
    'Daniel|Ricciardo', 'Carlos|Sainz', 'Oscar|Piastri', 'George|Russell', 'Valtteri|Bottas', 'Nelson|Piquet', 'Jenson|Button',
    'Mika|Häkkinen', 'Jackie|Stewart', 'Juan Manuel|Fangio', 'Nigel|Mansell', 'Damon|Hill', 'Gilles|Villeneuve', 'Pierre|Gasly',
  ],
  deportistas: [
    'Michael|Jordan', 'LeBron|James', 'Kobe|Bryant', 'Stephen|Curry', 'Usain|Bolt', 'Rafael|Nadal', 'Roger|Federer', 'Novak|Djokovic',
    'Serena|Williams', 'Muhammad|Ali', 'Mike|Tyson', 'Floyd|Mayweather', 'Canelo|Álvarez', 'Simone|Biles', 'Michael|Phelps',
    'Tom|Brady', 'Tiger|Woods', 'Egan|Bernal', 'Nairo|Quintana', 'Mariana|Pajón', 'Caterine|Ibargüen', 'Rigoberto|Urán',
    'Julio César|Chávez', 'Óscar|De La Hoya', 'Manny|Pacquiao', 'Shaquille|O\'Neal', 'Magic|Johnson', 'Larry|Bird', 'Dirk|Nowitzki',
    'Giannis|Antetokounmpo', 'Luka|Dončić', 'Carlos|Alcaraz', 'Jannik|Sinner', 'Naomi|Osaka', 'Iga|Swiatek', 'Venus|Williams',
    'Andre|Agassi', 'Pete|Sampras', 'Mónica|Seles', 'Lindsey|Vonn', 'Marc|Márquez', 'Valentino|Rossi', 'Jorge|Lorenzo',
    'Fabio|Quartararo', 'Tadej|Pogačar', 'Mark|Cavendish', 'Eliud|Kipchoge', 'Michael|Johnson', 'Carl|Lewis', 'Sergio|Higuita',
    'Daniel|Martínez', 'Miguel Ángel|López', 'Luis Javier|Mosquera', 'Jhonatan|Narváez', 'Sebastián|Henao',
  ],
  cine: [
    'Leonardo|DiCaprio', 'Brad|Pitt', 'Angelina|Jolie', 'Tom|Hanks', 'Robert|De Niro', 'Al|Pacino', 'Marlon|Brando', 'Meryl|Streep',
    'Julia|Roberts', 'Johnny|Depp', 'Will|Smith', 'Keanu|Reeves', 'Scarlett|Johansson', 'Margot|Robbie', 'Ryan|Gosling', 'Emma|Stone',
    'Jennifer|Lawrence', 'Christian|Bale', 'Morgan|Freeman', 'Denzel|Washington', 'Sandra|Bullock', 'Nicole|Kidman', 'Charlize|Theron',
    'Tom|Cruise', 'Harrison|Ford', 'Arnold|Schwarzenegger', 'Sylvester|Stallone', 'Bruce|Willis', 'Jackie|Chan', 'Bruce|Lee',
    'Salma|Hayek', 'Penélope|Cruz', 'Javier|Bardem', 'Antonio|Banderas', 'Gael|García Bernal', 'Diego|Luna', 'Eugenio|Derbez',
    'Sofía|Vergara', 'Pedro|Pascal', 'John|Leguizamo', 'Catalina|Sandino', 'Cantinflas|Moreno', 'Chespirito|Gómez', 'Tin Tan|Valdés',
    'Steven|Spielberg', 'Quentin|Tarantino', 'Christopher|Nolan', 'Martin|Scorsese', 'Guillermo|del Toro', 'Alfonso|Cuarón',
    'Alejandro|González Iñárritu', 'Anthony|Hopkins', 'Joaquin|Phoenix', 'Cate|Blanchett', 'Natalie|Portman', 'Anne|Hathaway',
    'Zendaya|Coleman', 'Timothée|Chalamet', 'Florence|Pugh', 'Robert|Downey', 'Chris|Hemsworth', 'Chris|Evans', 'Mark|Ruffalo',
    'Gal|Gadot', 'Dwayne|Johnson', 'Jason|Statham', 'Vin|Diesel', 'Jim|Carrey', 'Robin|Williams', 'Eddie|Murphy', 'Adam|Sandler',
    'Ben|Stiller', 'Owen|Wilson', 'Hugh|Jackman', 'Ewan|McGregor', 'Daniel|Craig', 'Sean|Connery', 'Roger|Moore', 'Clint|Eastwood',
    'John|Travolta', 'Nicolas|Cage', 'Jack|Nicholson', 'Dustin|Hoffman', 'Audrey|Hepburn', 'Marilyn|Monroe', 'Charles|Chaplin',
    'Ana|de Armas', 'Cecilia|Roth', 'Kate|Winslet', 'Helen|Mirren', 'Judi|Dench', 'Viola|Davis', 'Halle|Berry',
  ],
  seriesYPeliculas: [
    'Walter|White', 'Jesse|Pinkman', 'Saul|Goodman', 'Tony|Soprano', 'Sheldon|Cooper', 'Leonard|Hofstadter', 'Penny|Hofstadter',
    'Homer|Simpson', 'Marge|Simpson', 'Bart|Simpson', 'Lisa|Simpson', 'Eric|Cartman', 'Rick|Sánchez', 'Morty|Smith', 'Jon|Snow',
    'Daenerys|Targaryen', 'Tyrion|Lannister', 'Arya|Stark', 'Cersei|Lannister', 'Eleven|Hopper', 'Dustin|Henderson', 'Michael|Scott',
    'Dwight|Schrute', 'Jim|Halpert', 'Pam|Beesly', 'Ted|Mosby', 'Barney|Stinson', 'Chandler|Bing', 'Joey|Tribbiani', 'Ross|Geller',
    'Rachel|Green', 'Monica|Geller', 'Phoebe|Buffay', 'Gregory|House', 'Dexter|Morgan', 'Don|Draper', 'Beatriz|Pinzón',
    'Armando|Mendoza', 'Pedro|Coral', 'Don Ramón|Valdés', 'Quico|Matalascallando', 'Ñoño|Barriga', 'Señor|Barriga', 'Doña Florinda|Villalpando',
    'Profesor|Jirafales', 'Chavo|del Ocho', 'Jack|Sparrow', 'Darth|Vader', 'Luke|Skywalker', 'Han|Solo', 'Leia|Organa', 'Obi-Wan|Kenobi',
    'Indiana|Jones', 'James|Bond', 'Forrest|Gump', 'Rocky|Balboa', 'John|Wick', 'Neo|Anderson', 'Maximus|Meridius', 'Vito|Corleone',
    'Michael|Corleone', 'Hannibal|Lecter', 'Gandalf|el Gris', 'Frodo|Bolsón', 'Samsagaz|Gamyi', 'Harry|Potter', 'Hermione|Granger',
    'Ron|Weasley', 'Albus|Dumbledore', 'Severus|Snape', 'Buzz|Lightyear', 'Woody|Pride', 'Shrek|Ogro', 'Simba|León', 'Mufasa|León',
    'Elsa|Arendelle', 'Moana|Waialiki', 'Mulan|Fa', 'Aladdín|Agrabah', 'Marty|McFly', 'Emmett|Brown', 'Ellen|Ripley', 'Sarah|Connor',
    'Tyler|Durden', 'Patrick|Bateman', 'Jack|Dawson', 'Rose|DeWitt', 'Wednesday|Addams', 'Eddie|Munson', 'Joel|Miller', 'Din|Djarin',
    'Mike|Wazowski', 'James P.|Sullivan', 'Nemo|Marlin', 'Dory|Pez', 'Lightning|McQueen', 'Remy|Rata', 'Kevin|McCallister', 'Ace|Ventura',
  ],
  comics: [
    'Peter|Parker', 'Bruce|Wayne', 'Clark|Kent', 'Diana|Prince', 'Tony|Stark', 'Steve|Rogers', 'Natasha|Romanoff', 'Bruce|Banner',
    'Wade|Wilson', 'Logan|Howlett', 'Barry|Allen', 'Hal|Jordan', 'Arthur|Curry', 'Selina|Kyle', 'Matt|Murdock', 'Stephen|Strange',
    'Carol|Danvers', 'Miles|Morales', 'Charlie|Brown', 'Mafalda|Quino', 'Condorito|Cortisona', 'Astérix|el Galo', 'Obélix|el Galo',
    'Tintín|Hergé', 'Garfield|Arbuckle', 'Snoopy|Beagle', 'Lucy|van Pelt', 'Linus|van Pelt', 'Hulk|Verde', 'Thor|Odinson',
    'Loki|Laufeyson', 'Wanda|Maximoff', 'Pietro|Maximoff', 'Scott|Lang', 'Clint|Barton', 'T\'Challa|Udaku', 'Shuri|Udaku',
    'Dick|Grayson', 'Jason|Todd', 'Barbara|Gordon', 'Harleen|Quinzel', 'Oswald|Cobblepot', 'Lex|Luthor', 'Kara|Zor-El',
    'Billy|Batson', 'Ororo|Munroe', 'Charles|Xavier', 'Erik|Lehnsherr', 'Scott|Summers', 'Jean|Grey', 'Kitty|Pryde', 'Remy|LeBeau',
    'Reed|Richards', 'Sue|Storm', 'Johnny|Storm', 'Ben|Grimm', 'Frank|Castle', 'Danny|Rand', 'Luke|Cage', 'Jessica|Jones',
    'Goku|Son', 'Vegeta|Saiyajin', 'Naruto|Uzumaki', 'Sasuke|Uchiha', 'Monkey D.|Luffy', 'Roronoa|Zoro', 'Ash|Ketchum',
    'Sailor|Moon', 'Doraemon|Nobi', 'Nobita|Nobi', 'Shin|Chan', 'Inuyasha|Higurashi',
  ],
  cantantesColombianos: [
    'Shakira|Mebarak', 'Juanes|Aristizábal', 'Carlos|Vives', 'Maluma|Londoño', 'J Balvin|Osorio', 'Karol G|Giraldo', 'Fonseca|Gómez',
    'Silvestre|Dangond', 'Feid|Villada', 'Camilo|Echeverry', 'Sebastián|Yatra', 'Ryan|Castro', 'Kali|Uchis', 'Totó|la Momposina',
    'Joe|Arroyo', 'Diomedes|Díaz', 'Jorge|Celedón', 'Fanny|Lu', 'Andrés|Cepeda', 'Kevin|Roldán', 'Greeicy|Rendón', 'Manuel|Turizo',
    'Blessd|Medellín', 'Yeison|Jiménez', 'Darío|Gómez', 'Jessi|Uribe', 'Pipe|Bueno', 'Paola|Jara', 'Marbelle|Cabrera', 'Carlos|Rueda',
    'Alci|Acosta', 'Binomio|de Oro', 'Rafael|Orozco', 'Jorge|Oñate', 'Peter|Manjarrés', 'Poncho|Zuleta', 'Iván|Villazón',
    'Martín|Elías', 'Kaleth|Morales', 'Elder|Dayán', 'Mike|Bahía', 'Nicky|Jam', 'Bomba|Estéreo',
    'Alkilados|Medellín', 'Cali|y El Dandee', 'Tito|Gómez', 'Nelson|Pinedo',
    'Lisandro|Meza', 'Aníbal|Velásquez', 'Santiago|Cruz', 'Luis|Alberto Posada',
  ],
  cantantesMexicanos: [
    'Ed|Maverick', 'Luis|Miguel', 'Juan|Gabriel', 'Vicente|Fernández', 'Pedro|Infante', 'Jorge|Negrete', 'José|José',
    'Alejandro|Fernández', 'Christian|Nodal', 'Peso|Pluma', 'Natanael|Cano', 'Carín|León', 'Julión|Álvarez', 'Gloria|Trevi',
    'Thalía|Sodi', 'Paulina|Rubio', 'Lupita|D\'Alessio', 'Ana|Gabriel', 'Alejandra|Guzmán', 'Julieta|Venegas', 'Natalia|Lafourcade',
    'Belinda|Peregrín', 'Dulce|María', 'Anahí|Puente', 'Fher|Olvera', 'Pepe|Aguilar', 'Ángela|Aguilar', 'Chavela|Vargas',
    'Selena|Quintanilla', 'Carla|Morrison', 'Cuco|Hernández', 'Eduin|Caz', 'Junior|H', 'Gerardo|Ortiz', 'Ariel|Camacho',
    'Espinoza|Paz', 'Marco Antonio|Solís', 'Joan|Sebastian', 'Yuridia|Jiménez', 'Alejandra|Ávalos', 'Ana|Bárbara', 'Lola|Beltrán',
    'Pedro|Fernández', 'Emmanuel|Acha', 'Cristian|Castro', 'Daniela|Romo', 'Yuri|Rubio', 'Sasha|Sokol', 'Benny|Ibarra',
    'Manuel|Mijares', 'Rocío|Dúrcal', 'Lucero|Hogaza', 'Ximena|Sariñana', 'León|Larregui', 'Danna|Paola',
    'Kenia|Os', 'Grupo|Firme', 'Fuerza|Regida', 'Tito|Double P', 'Netón|Vega', 'Ivan|Cornejo', 'Oscar|Maydon',
  ],
  musicaInternacional: [
    'Michael|Jackson', 'Freddie|Mercury', 'Elvis|Presley', 'Madonna|Ciccone', 'Beyoncé|Knowles', 'Taylor|Swift', 'Bad|Bunny',
    'Rihanna|Fenty', 'Adele|Adkins', 'Bruno|Mars', 'Lady|Gaga', 'Ricky|Martin', 'Enrique|Iglesias', 'Marc|Anthony', 'Daddy|Yankee',
    'Don|Omar', 'Luis|Fonsi', 'Celia|Cruz', 'Selena|Gomez', 'Justin|Bieber', 'Billie|Eilish', 'Dua|Lipa', 'Harry|Styles',
    'Ed|Sheeran', 'Drake|Graham', 'Eminem|Mathers', 'Kanye|West', 'Bob|Marley', 'John|Lennon', 'Paul|McCartney', 'Mick|Jagger',
    'Kurt|Cobain', 'Amy|Winehouse', 'Whitney|Houston', 'Prince|Nelson', 'David|Bowie', 'Elton|John', 'Céline|Dion', 'Shania|Twain',
    'Jennifer|López', 'Rosalía|Vila', 'Pablo|Alborán', 'Alejandro|Sanz', 'Julio|Iglesias', 'Raphael|Martos', 'Joaquín|Sabina',
    'Fito|Páez', 'Charly|García', 'Soda|Stereo', 'Rubén|Blades', 'Willie|Colón', 'Héctor|Lavoe', 'Tito|Puente', 'Gloria|Estefan',
    'Camila|Cabello', 'Ariana|Grande', 'Katy|Perry', 'Miley|Cyrus', 'Britney|Spears', 'Christina|Aguilera', 'Shawn|Mendes',
    'The|Weeknd', 'Post|Malone', 'Travis|Scott', 'Snoop|Dogg', 'Dr.|Dre', 'Jay-Z|Carter', 'Nicki|Minaj', 'Cardi|B', 'Lizzo|Jefferson',
    'Olivia|Rodrigo', 'Sabrina|Carpenter', 'Doja|Cat', 'Rauw|Alejandro', 'Anuel|AA', 'Ozuna|Rosado', 'Myke|Towers', 'Sech|Panamá',
    'Becky|G', 'Natti|Natasha', 'Lele|Pons', 'Pitbull|Pérez', 'Wisin|y Yandel', 'Tego|Calderón', 'Residente|Pérez', 'Calle|13',
  ],
  cultura: [
    'Gabriel|García Márquez', 'Frida|Kahlo', 'Fernando|Botero', 'Pablo|Picasso', 'Salvador|Dalí', 'Albert|Einstein', 'Marie|Curie',
    'Isaac|Newton', 'Nikola|Tesla', 'Steve|Jobs', 'Bill|Gates', 'Oprah|Winfrey', 'Walt|Disney', 'Pablo|Neruda', 'Julio|Cortázar',
    'Mario|Vargas Llosa', 'Octavio|Paz', 'Jorge Luis|Borges', 'Isabel|Allende', 'Diego|Rivera', 'Leonardo|da Vinci',
    'Miguel|de Cervantes', 'William|Shakespeare', 'Charles|Darwin', 'Stephen|Hawking', 'Carl|Sagan', 'Nelson|Mandela',
    'Mahatma|Gandhi', 'Madre|Teresa', 'Neil|Armstrong', 'Yuri|Gagarin', 'Jacques|Cousteau', 'Cristóbal|Colón',
  ],
};

const lista = [PERSONA_OBLIGATORIA, ...Object.values(GRUPOS).flat()].map((s) => {
  const [nombre, apellido] = s.split('|');
  return { nombre, apellido, clave: `${nombre} ${apellido}`.toLowerCase() };
});

const claves = lista.map((p) => p.clave);
const repetidos = claves.filter((c, i) => claves.indexOf(c) !== i);
if (repetidos.length) throw new Error(`M0-nombres.mjs tiene nombres repetidos: ${repetidos.join(', ')}`);

/** [{ nombre, apellido }], con la persona obligatoria primero y sin repetidos. */
export const PERSONAS = lista.map(({ nombre, apellido }) => ({ nombre, apellido }));
