import { SITE_DESCRIPTION, SITE_TITLE } from '../consts';
import { getPosts } from '../posts';

// A list of the posts for AI tools, in the format described at https://llmstxt.org
export async function GET(context) {
	const posts = await getPosts();
	const url = (path) => new URL(path, context.site).href;

	const lines = [
		`# ${SITE_TITLE}`,
		'',
		`> ${SITE_DESCRIPTION}`,
		'',
		'## Posts',
		'',
		...posts.map(
			({ id, data }) => `- [${data.title}](${url(`/post/${id}/`)}): ${data.description}`,
		),
		'',
		'## Optional',
		'',
		`- [RSS feed](${url('/rss.xml')}): New posts, newest first`,
		'',
	];

	return new Response(lines.join('\n'), {
		headers: { 'Content-Type': 'text/plain; charset=utf-8' },
	});
}
