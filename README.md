# Shared expenses

This is a side project to learn more about Cloudflare Workers and HTMX while
being an app that I might actually use at some point. While on a trip (my
primary use case, but this could work any time there are expenses shared
between people), different people are buying things with the intention that
everybody pays the same at the end. This app will consolidate all the expenses
and figure out who owes who. There are a number of apps and websites like this
bug again: learning/side project.


## Technical bits

The goal is to be lightweight and fast. To start, at least, there will be no
accounts or Users. Creating a trip (maybe need a better model name) will create
a hashed ID, that will be saved in localstorage. Sharing that link will
"invite" others, and anybody that views a trip will have that ID added in their
localstorage. There's no limit to the number of trips somebody could see.

Within a trip, there's probably a list of names of people on the trip (added up
front to make adding expenses quicker). A summary of expenses are shown (all
details are probably a separate page), and a way to add new expenses. New
expenses have an amount and who is splitting it. There needs to be some logic
for whether the split will be even, but that can come later.

There will likely be more over time but this is the start.

Expense data is stored in Durable Workers. Pages are hosted on a Cloudflare
Worker - lots of static HTML, some as full pages and some partials served to
HTMX.
