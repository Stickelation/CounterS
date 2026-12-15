import {createHostedServer} from './hosted-server.js';

const host=process.env.RENDER_EXTERNAL_HOSTNAME;
if(process.env.RENDER!=='true'||!/^[a-z0-9-]+\.onrender\.com$/.test(host??'')){
 throw Error('Hosted startup requires a Render web service. Use npm start locally.');
}
createHostedServer({origin:'https://'+host,render:true})
 .listen(Number(process.env.PORT||10000),'0.0.0.0');
